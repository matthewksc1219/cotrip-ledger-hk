# 同遊清帳簿 CoTrip Ledger HK

旅行同團體活動嘅收支、分帳同結算 WebApp。免費、冇廣告、免登入，資料只存你部裝置。

**公開網站：** https://matthewksc1219.github.io/cotrip-ledger-hk/

> 名稱係工作名，商標、域名同社交帳號未正式查冊，唔聲稱已清權。

## 功能

- **活動同行程**：逐日行程、預算、參加者名單；參加者可中途加入／退出，家庭小組同監護人安排都處理到。活動可封存、複製，附 Emoji 同封面色。
- **逐筆收支**：收入同支出分開記；每筆可按唔同份數、指定金額、百分比或額外加減分攤，付款人同應負擔人分開——唔係次次平均分，人數每次唔同都得。
- **快速入數**：常用幣種、類別、付款人同最近分攤組合一頁點選，複製最近／昨日支出。
- **多幣種同匯率鎖定**：可主動取得公開匯率作建議（標示來源同更新時間，可手動改）；每筆儲存後鎖定匯率，之後匯率變動唔會改走舊帳。取唔到匯率會如實提示，唔填假數。
- **結算雙視圖**：最少轉帳同點對點逐筆結算，兩邊總額一致；點對點可追溯原支出，支援部分還款同還款紀錄。
- **收款資料**：參加者可填 FPS 轉數快、PayMe、AlipayHK、WeChat Pay 或銀行備註；預設遮罩顯示，你主動按先複製，匯出預設唔包完整資料。
- **一鍵複製結算文字**：全團 WhatsApp 友善摘要、禮貌還款提醒，或只複製某一位參加者嘅結算。
- **格仔總表同報表**：逐人逐筆格仔表、分類統計、預算檢查；報表可鎖定，鎖定後唔受之後改動影響。
- **行程海報**：制訂行程後一撳生成攻略式海報圖片（逐日卡片、日期星期自動計算），三款原創模板（晨光暖色／清爽藍天／簡約高對比）、直式 1080×1350／正方 1080×1080／A4 三種尺寸，標題、副標題、溫馨提示可改，揀邊幾日入圖，時間／交通／預計費用／參加者名／Plan B 可開關（費用同參加者名預設唔顯示，預訂編號同收款資料永不入圖）。本機生成 PNG，支援系統分享，離線可用；項目太多自動分多張，唔截斷文字。
- **匯出**：CSV、行程 ICS、格仔表 PNG、列印版面。
- **備份同匯入**：匯出／匯入備份檔，可密碼加密（AES-GCM）；匯入前先預覽，可「僅今次檢視」唔儲存。
- **AI 輔助（自備 Key）**：可選用自己嘅 AI API Key 生成行程草稿、辨識收據、文字入數草稿；所有 AI 草稿都要你逐項確認先入帳，唔會自動訂票或付款。
- **示範活動**：一鍵建立「香港＋深圳一日遊」示範試玩完整流程，試完一鍵刪除，唔混入真實統計。
- **易用同無障礙**：一般／進階模式、字體三級、隱藏金額、本機 PIN 鎖、減少動畫；繁體中文（香港用字）／簡體中文／英文即時切換。
- **加到主畫面**：經瀏覽器加到主畫面全屏開啟。首次開啟需要網絡；之後資料同功能喺本機運作，唔聲稱 100% 離線安裝。

## 私隱

- 財務資料、收款資料同 AI Key **只存你部裝置嘅瀏覽器 localStorage**，唔上傳任何後端伺服器，冇帳戶、冇追蹤、冇廣告。
- 只有兩個情況會連出裝置，而且都係你主動觸發：
  1. 你按「取得匯率建議」時，向公開匯率服務（ExchangeRate-API open access）查詢匯率——只送幣種代碼，唔送你嘅帳目。
  2. 你設定咗自己嘅 AI Key 並使用 AI 功能時，請求直接去你揀嘅 AI 供應商；Key 只存裝置、唔入備份匯出，費用由你同供應商結算（BYOK，自付）。
- 收款資料只存裝置、預設遮罩；唔好輸入密碼、驗證碼或完整敏感資料，銀行填備註（銀行名＋尾四位）就夠。

## ⚠️ 資料備份警告

資料只存喺呢部裝置嘅瀏覽器：**清除瀏覽器資料、換機或瀏覽器出問題，紀錄會唔見，而且冇伺服器副本可以還原。** 請定期喺「設定」匯出備份檔，存去你自己嘅雲端硬碟（例如 Google Drive／OneDrive）或第二部裝置。加密備份嘅密碼唔會儲存，忘記密碼將無法還原。

## 使用方法

1. 開公開網站（或加到主畫面）。
2. 第一次用可先開「示範活動」試完整流程。
3. 新增活動：填日期、目的地、幣種同參加者。
4. 逐日加行程同收支；每筆揀付款人同分攤方式。
5. 去「報表」睇結算雙視圖，複製結算文字俾參加者，記錄還款。
6. 定期匯出備份。

## 開發

```sh
bun install
bun run dev      # 本機開發
bun run build    # 型別檢查 + 靜態建置（dist/）
```

技術：React + TypeScript + Vite + Tailwind CSS。部署：GitHub Actions 建置後發布到 GitHub Pages（`.github/workflows/pages.yml`）。

## English summary

CoTrip Ledger HK is a free, ad-free, no-sign-in web app for trip and group
activity expenses: day-by-day itinerary, income and expenses with unequal
shares per entry (weights, fixed amounts, percentages, adjustments),
multi-currency with per-entry locked exchange rates, and settlement in two
views (minimum transfers and pairwise, with partial repayments). Receiving
details (FPS, PayMe, AlipayHK, WeChat Pay, bank note) are masked by default.
All financial data, receiving details and optional AI keys (BYOK, at your own
cost) stay in your browser's localStorage and are never uploaded. Export a
backup regularly — clearing browser data deletes your records with no server
copy to restore from. Trilingual UI: Traditional Chinese (Hong Kong),
Simplified Chinese, English. Working name; trademark not yet formally
checked.

## License

MIT — see [LICENSE](LICENSE). 免費使用，冇廣告。
