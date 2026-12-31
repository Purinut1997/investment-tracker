import { NextRequest, NextResponse } from 'next/server'
import { auth } from '@/auth'
import { callGemini } from '@/lib/ai/gemini-client'
import { parseModelJson } from '@/lib/ai/model-contracts'
import { isExtractionEnvelope, normalizeExtraction } from '@/lib/ai/transaction-extraction'
import {
  formatExtractionContextForPrompt,
  loadUserExtractionContext,
} from '@/lib/ai/extraction-context'

export const maxDuration = 60 // Allow longer processing for extensive reports

export async function POST(req: NextRequest) {
  const session = await auth()
  if (!session?.user?.id) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  }

  try {
    const { prompt } = await req.json()
    if (typeof prompt !== 'string' || !prompt.trim() || prompt.length > 20_000) {
      return NextResponse.json({ error: 'Invalid prompt' }, { status: 400 })
    }

    // Load user's accounts, portfolio assets, recent txns (for duplicate check), and Bangkok clock
    const ctx = await loadUserExtractionContext(session.user.id)
    const contextPromptBlock = formatExtractionContextForPrompt(ctx)

    const systemPrompt = `คุณคือ AI ผู้เชี่ยวชาญด้านการเงินและการลงทุนที่ทำหน้าที่วิเคราะห์ข้อความ, รายงานสรุปการซื้อขาย หรือ Statement ทางการเงิน
หน้าที่ของคุณคือสกัดข้อมูลธุรกรรมการลงทุนทั้งหมดที่พบในข้อความ ไม่ว่าจะระบุหุ้นตัวเดียว หรือหลายหุ้น หลายรายการพร้อมกัน

กฎการประมวลผลอย่างเคร่งครัด:
1. สกัดข้อมูลธุรกรรม "ทั้งหมด" ที่พบในข้อความลงใน Array "transactions" ไม่จำกัดจำนวนรายการ
2. หากข้อความมีหลายหุ้น (เช่น ซื้อ NVDA, ขาย MU, รับปันผล GOOGL, ซื้อ AAPL) ให้แยกเป็นแต่ละรายการธุรกรรมอย่างชัดเจน
3. จัดหมวดหมู่ txnType:
   - "BUY": ซื้อหุ้น, เข้าซื้อ, DCA, เติมพอร์ต
   - "SELL": ขายหุ้น, ขายทำกำไร, ตัดขาดทุน
   - "DIVIDEND": ได้รับเงินปันผล (Dividend)
   - "FEE": ค่าธรรมเนียมเดี่ยว (เช่น ค่าธรรมเนียมโอน/จัดการ)
   - "DEPOSIT": ฝากเงินเข้าบัญชี
   - "WITHDRAW": ถอนเงินออกจากบัญชี
4. การแปลงวันที่สัมพัทธ์และปี พ.ศ. เป็น ค.ศ. (อ้างอิงวันปัจจุบันในบริบท Asia/Bangkok):
   - "วันนี้" -> ${ctx.todayBangkok.isoDate}
   - "เมื่อวาน" -> ${ctx.todayBangkok.yesterdayIsoDate}
   - "X วันที่แล้ว" -> คำนวณย้อนกลับจาก ${ctx.todayBangkok.isoDate}
   - หากระบุปี พ.ศ. เช่น "2568" = 2025, "2569" = 2026 (ลบ 543) หรือปีสั้น "68" = 2025, "69" = 2026
   - หากระบุเพียงวันและเดือนโดยไม่มีปี ให้ใช้ปีปัจจุบัน (${ctx.todayBangkok.isoDate.slice(0, 4)})
   - เดือนไทย: ม.ค.=01, ก.พ.=02, มี.ค.=03, เม.ย.=04, พ.ค.=05, มิ.ย.=06, ก.ค.=07, ส.ค.=08, ก.ย.=09, ต.ค.=10, พ.ย.=11, ธ.ค.=12
   - หากไม่ระบุวันที่เลย ให้คืน null
5. สินทรัพย์และตลาด (เทียบกับรายการสินทรัพย์ในพอร์ตของผู้ใช้ก่อนเสมอ):
   - แปลงชื่อหุ้นภาษาไทย/ชื่อเล่น/ชื่อบริษัท (เช่น ปตท -> PTT, กสิกร -> KBANK, แอปเปิ้ล -> AAPL, กูเกิล -> GOOGL, อินวิเดีย -> NVDA, เอสซีบี -> SCB) ให้เป็น ticker มาตรฐานตัวพิมพ์ใหญ่ที่ตรงกับพอร์ตผู้ใช้
   - Market: "US" สำหรับหุ้นสหรัฐ, "TH" สำหรับหุ้นไทย, "CRYPTO" สำหรับคริปโต
   - Currency: "USD" สำหรับหุ้น US, "THB" สำหรับหุ้นไทย
   - ทองคำ Dime! (ทอง 99.99% / ซื้อทองใน Dime / XAU / ออนซ์):
     * ให้ใส่ ticker: "XAU", assetName: "Dime! Gold 99.99% (USD/oz)", assetType: "gold", market: "US", currency: "USD", fee: 0 (ถ้าไม่ระบุ), quantity ในหน่วย "oz" (หากผู้ใช้ระบุเป็นกรัมให้แปลงเป็น oz = กรัม / 31.1034768)
   - ทองคำแท่งไทย 96.5% (บาททองคำ / Gold NOW / ฮั่วเซ่งเฮง):
     * ให้ใส่ ticker: "GOLD965", assetName: "ทองคำแท่งไทย 96.5% (THB/บาททอง)", assetType: "gold", market: "TH", currency: "THB", fee: 0 (ถ้าไม่ระบุ), quantity ในหน่วย "บาททองคำ"
6. ยอดเงิน ภาษีร้อยละ และค่าธรรมเนียม:
   - กรณีเงินปันผลที่ระบุภาษีเป็นเปอร์เซ็นต์ (เช่น "รับปันผล AAPL 10 USD หักภาษี 15%" หรือ "ปันผล SCB 500 บาท หักภาษี 10%"):
     * ให้คำนวณตรงๆ: dividendGrossAmount: 10, taxWithheld: 1.5, totalAmount: 8.5, quantity: null, pricePerUnit: null
     * เงินปันผลใช้วันที่เงินเข้าจริง เก็บ brokerReference เมื่อระบุไว้ตรงๆ
   - กรณีระบุยอดเงินรวม (เช่น 'ซื้อ MU 690.00 USD' หรือ 'ขาย EOSE 94.66 USD') แต่ไม่ได้ระบุจำนวนหุ้นหรือราคาต่อหุ้น:
     * ให้ใส่ totalAmount เท่ากับยอดเงินนั้น และคืน quantity / pricePerUnit เป็น null ถ้าไม่มีหลักฐาน
   - กรณีระบุจำนวนหุ้นและยอดรวม (เช่น 'ซื้อ NVDA 2 หุ้น รวม 260 USD') แต่ไม่ระบุราคาต่อหุ้น ให้คืน pricePerUnit เป็น null ได้ (ระบบจะคำนวณให้)
   - กรณีระบุจำนวนหุ้นแต่ไม่ระบุยอดเงินรวมและราคา (เช่น 'ขาย NVDA 0.9432 หุ้น'): ให้คืน pricePerUnit และ totalAmount เป็น null
   - fee: ค่าคอมมิชชันและค่าธรรมเนียมรวมทั้งหมด
     * หุ้นไทย (THB): รวม ค่าคอมมิชชั่น + ค่าธรรมเนียมอื่นๆ (Trading/Clearing/Regulatory fee) + VAT 7%
     * หุ้นสหรัฐฯ (USD) ตอนซื้อ: รวม ค่าคอมมิชชั่น + VAT 7%
     * หุ้นสหรัฐฯ (USD) ตอนขาย: รวม ค่าคอมมิชชั่น + VAT 7% + SEC Fee + TAF Fee
   - totalAmount: มูลค่ารวมสุทธิ (ซื้อ: (quantity * pricePerUnit) + fee, ขาย: (quantity * pricePerUnit) - fee - taxWithheld, ปันผล: ยอดเงินเข้าสุทธิหลังหักภาษี/ค่าธรรมเนียม, ค่าธรรมเนียมเดี่ยว: fee)
7. การจับคู่บัญชี (matchedAccountId):
   - คืน matchedAccountId เป็น null เสมอ และใส่ accountName เฉพาะชื่อบัญชีที่ระบุในข้อความหรือตรงกับรายการบัญชีของผู้ใช้ (ถ้าไม่ระบุให้คืน null)
8. ตอบกลับเป็น JSON Object เท่านั้น ห้ามมีคำอธิบายหรือ Markdown อื่นใด`

    const userPrompt = `ข้อความหรือรายงานธุรกรรมการลงทุนของผู้ใช้:
"""
${prompt}
"""

${contextPromptBlock}

กรุณาวิเคราะห์และคืนค่าเป็น JSON Object ตาม Schema นี้เท่านั้น:
{
  "summary": "สรุปสั้นๆ เช่น พบ 3 รายการธุรกรรม: ซื้อ NVDA, ขาย MU, รับปันผล GOOGL",
  "transactions": [
    {
      "id": "txn_1",
      "txnType": "BUY" | "SELL" | "DIVIDEND" | "FEE" | "DEPOSIT" | "WITHDRAW",
      "ticker": "NVDA",
      "assetName": "NVIDIA Corporation",
      "market": "US" | "TH" | "CRYPTO",
      "assetType": "stock" | "fund" | "crypto" | "bond" | "gold",
      "quantity": 10,
      "pricePerUnit": 120,
      "fee": 2,
      "taxWithheld": 0,
      "dividendGrossAmount": null,
      "brokerReference": null,
      "totalAmount": 1202,
      "currency": "USD",
      "txnDate": "${ctx.todayBangkok.isoDate}",
      "matchedAccountId": null,
      "accountName": "Dime! USD",
      "note": "string (ข้อความเพิ่มเติมหรือหมายเหตุ)",
      "confidence": 0.95
    }
  ],
  "cashBalances": [
    {
      "matchedAccountId": null,
      "accountName": "Dime! Save",
      "currency": "THB",
      "cashAmount": 0,
      "accruedInterest": 0
    }
  ]
}`

    const { text, modelUsed } = await callGemini({
      userId: session.user.id,
      prompt: userPrompt,
      logType: 'quick_add_multimodal',
      systemInstruction: systemPrompt,
      responseMimeType: 'application/json',
      validateJson: isExtractionEnvelope,
      thinkingBudget: 256,
    })

    const data = normalizeExtraction(parseModelJson(text), ctx.accounts, undefined, {
      preferredAccountByAssetKey: ctx.preferredAccountByAssetKey,
      knownAssetsByTicker: ctx.knownAssetsByTicker,
      existingTransactions: ctx.existingSignatures,
      autoMatchSingleCurrencyAccount: true,
    })
    return NextResponse.json({ ...data, modelUsed })
  } catch (error: any) {
    console.error('[ai-advisor quick-add]', error)
    return NextResponse.json({ error: error.message || 'AI parsing failed' }, { status: 500 })
  }
}
