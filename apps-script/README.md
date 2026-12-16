# PAOR-TRK — Google Apps Script (auto-deploy)

โค้ด backend ที่รับข้อมูลจากหน้าเว็บ (`index.html`) ไปบันทึกลง Google Sheets
GitHub Actions จะ push โค้ดในโฟลเดอร์นี้ขึ้นโปรเจกต์ Apps Script อัตโนมัติทุกครั้งที่ push

- Script ID: ตั้งไว้ใน `../.clasp.json`
- ไฟล์ที่ซิงค์: ทุกไฟล์ใน `apps-script/` (`.gs`, `appsscript.json`)

## ตั้งค่าครั้งเดียว (One-time setup)

1. เปิด **Apps Script API**: https://script.google.com/home/usersettings → เปิด On
2. ที่เครื่องตัวเอง (มี Node.js) รัน:
   ```bash
   npm install -g @google/clasp
   clasp login
   ```
   จะได้ไฟล์ credential ที่ `~/.clasprc.json`
3. เอาเนื้อหาไฟล์ `~/.clasprc.json` (ทั้งไฟล์ เป็น JSON บรรทัดเดียว) ไปใส่เป็น **GitHub Secret**:
   - Repo → Settings → Secrets and variables → Actions → New repository secret
   - Name: `CLASPRC_JSON`
   - Value: เนื้อหาไฟล์ `.clasprc.json`
4. (ไม่บังคับ) ถ้าต้องการให้ **URL `/exec` คงที่** ทุกการ deploy:
   - สร้าง deployment ครั้งแรกเอง: `clasp deploy` → จะได้ Deployment ID
   - ใส่เป็น Secret ชื่อ `DEPLOYMENT_ID`
   - ถ้าไม่ใส่ workflow จะแค่ push โค้ด (ไม่สร้าง version ใหม่อัตโนมัติ)

## หลังตั้งค่าเสร็จ
push โค้ดเข้า branch `main` หรือ `claude/vibrant-fermi-2svolt` → GitHub Actions รัน `clasp push` ให้อัตโนมัติ

> หมายเหตุ: credential ของ clasp มีวันหมดอายุ ถ้า Actions เริ่ม error เรื่องล็อกอิน ให้ `clasp login` ใหม่แล้วอัปเดต secret `CLASPRC_JSON`

---

# API (Phase 1) — เครื่องมือวิจัยแบบ data-driven + versioning

โมเดลข้อมูล 5 ชีต: `Instruments`, `Versions`, `Items`, `ExpertReviews`, `Responses`

## เริ่มใช้งานครั้งแรก
ส่ง POST `{"action":"setup","seedDemo":true}` ครั้งเดียว เพื่อสร้างชีตทั้งหมด (+ ข้อมูลตัวอย่าง)

## GET (อ่าน) — `?action=`
| action | พารามิเตอร์ | ได้อะไร |
|---|---|---|
| `ping` | - | เช็กว่าเว็บแอปทำงาน |
| `instruments` | - | รายการเครื่องมือทั้งหมด |
| `instrument` | `id` [`version`] | metadata + ข้อคำถาม + ประวัติเวอร์ชัน |
| `reviews` | `id` [`version`] | คำตอบผู้ทรง + IOC รายข้อ |
| `responses` | `id` [`version`] | คำตอบกลุ่มตัวอย่าง |
| `analysis` | `id` [`version`] | IOC + Cronbach alpha + mean/SD รายข้อ |

## POST (เขียน) — body JSON `{"action":...}`
| action | body | ทำอะไร |
|---|---|---|
| `setup` | `seedDemo` | สร้างชีต (เรียกซ้ำได้) |
| `saveInstrument` | `instrument_id?`, `name`, `type`, `scale`, `phase` | สร้าง/แก้ทะเบียนเครื่องมือ (draft) |
| `saveItems` | `instrument_id`, `items[]` | บันทึกข้อคำถาม (ถ้าเวอร์ชันถูก freeze แล้วจะสร้างเวอร์ชันใหม่ให้อัตโนมัติ) |
| `sendToReview` | `id`, `author?`, `note?` | freeze เป็นฉบับส่งผู้ทรง (ล็อก) |
| `publish` | `id`, `author?`, `note?` | freeze เป็นฉบับใช้จริง (ล็อก) |
| `submitReview` | `instrument_id`, `version`, `expert_id?`, `reviews[]` | บันทึกคะแนน IOC ของผู้ทรง |
| `submitResponse` | `instrument_id`, `version`, `group?`, `phase?`, `answers` | บันทึกคำตอบกลุ่มตัวอย่าง |

### วงจรการใช้งาน (สถานะเครื่องมือ)
```
draft (แก้อิสระ) --sendToReview--> review (ล็อก, ผู้ทรงให้ IOC)
   ^                                     |
   |  saveItems อีกครั้ง = เวอร์ชันใหม่    v
   +----------------------------- publish --> published (ล็อก, เก็บคำตอบกลุ่มตัวอย่าง)
```
คำตอบทุกชุดผูกกับ `(instrument_id, version)` → แก้เครื่องมือได้เรื่อยๆ โดยข้อมูลเก่าไม่ปน

> เกณฑ์ IOC ผ่านรายข้อ: ค่าเฉลี่ย >= 0.5 (ปรับได้ที่ `IOC_PASS_THRESHOLD` ใน Code.gs)

---

# Phase 1 (ขยาย) — เครื่องมือจริงครบ 10 ชุด

โมเดลขยายให้รองรับเครื่องมือหลายชนิด (`Seed.gs` มีข้อมูลจริงทั้งหมด):

- `Instruments` เพิ่มคอลัมน์ `category`: `rating` / `screening` / `record` / `registry` / `audit` / `observation` / `qualitative`
- `Items` เพิ่ม `section`, `domain`, `scale_type`, `options`, `required`
  - scale_type: `likert5`, `checkbox3` (มี/ไม่มี/ไม่ทราบ), `present4` (พบ/ไม่พบ/ไม่ได้สังเกต/ไม่เกี่ยวข้อง), `audit`, `open`, `choice`, `number`, `date`, `text`
- ตารางใหม่ `Interpretations`: เกณฑ์แปลผล (`band` = ช่วงค่าเฉลี่ย, `rule` = กฎคัดกรอง, `formula` = สูตร)
- `Responses` เพิ่ม `round` (ครั้งที่คัดกรอง/รอบเก็บข้อมูล)

การวิเคราะห์แยกตาม `category`: `rating` → mean/SD + Cronbach + แปลผลตามเกณฑ์; `screening` → สรุปตามกฎ; ชนิดอื่นเก็บครบและใช้ IOC ตรวจความตรงเนื้อหาได้

เครื่องมือ 10 ชุด (รวม 161 ข้อ): 1 บันทึกสถานการณ์ย้อนหลัง, 2 สัมภาษณ์บุคลากร, 3 สัมภาษณ์ผู้ป่วย/ผู้ดูแล, 4 สนทนากลุ่ม, 5 คัดกรองอาการ, 6 ทะเบียนเฝ้าระวัง, 7 ตรวจสอบคุณภาพข้อมูล, 8 สังเกตแบบมีส่วนร่วม, 9 แบบสอบถามการรับรู้ (TAM/Likert), 10 สะท้อนผล CFIR
