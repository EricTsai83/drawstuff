# 共編授權、儲存與退休契約

- 狀態：protocol 7；存取模型與明文房間依 plan 21，2026-10-10 部署並完成正式驗收（plan 已完成，見 git history；部署與驗收紀錄見 [DO 部署 runbook §6](../operations/collaboration-do-deployment.md)）。房間改名與列表脈絡（plan 23）2026-10-11 部署：`last_opened_at` 以 `db:push` 新增，正式環境以兩個帳號驗收——非擁有者 `set-label` 得 403 `forbidden`，擁有者改名後 Neon 房間列與兩人的列表同為新名稱，受邀者的 `last_opened_at` 已投影、未開啟的擁有者為 null。18B 已於 2026-10-08 依擁有者決定收尾。
- 驗收證據與結案決定：[部署 runbook](../deployment/collaboration-reset/README.md)。
- 後續排查（18D）的結案與延後決定：[18D 結案](../deployment/collaboration-reset/README.md#18d-結案2026-10-12)。

18B 的授權／資料模型與重置工作已交付。結案接受已記錄的延遲與驗證限制，不代表原 P3 全項通過或產品沒有 bug。

## 房間與權限

Room Durable Object（`CollaborationRoomV2`）的 SQLite 是房間權限唯一權威；PostgreSQL 保存明文快照、附件記錄、儲存屏障與列表投影。列表投影不是授權來源。房間不做端對端加密：與「我的場景」相同，以登入與權限保護，傳輸由 WSS／HTTPS 加密。Identity proof 只證明身分（subject、已驗證 email、lifecycle version），不授予角色；受控入口必須檢查當前 Room 權限與 lifecycle 登記。

### 邀請連結

擁有者可用 `set-invite-link` 建立或重新產生連結。每個房間同時只有一組有效邀請碼，由 Room 隨機產生，預設角色為 viewer，可選 editor。自建立起 7 天內可重複使用，受房間既有的 200 筆邀請名單上限約束。傳入 `none` 即撤銷。舊房間原本的公開存取權保留至擁有者第一次建立或撤銷邀請連結，切換時會關閉一般存取權並執行 storage fence。Web 不再開放啟用一般存取權。

連結格式為 `?collab-room=<id>#invite=<uuid>`。只有擁有者的管理查詢會收到有效邀請碼。Google 登入前將邀請碼暫存在該分頁的 sessionStorage，限同一房間、同一次登入回呼的隨機識別碼（`collab-resume`）且 15 分鐘內有效。一般房間網址不會兌換先前未完成的登入。若瀏覽器禁止暫存，登入後須重新開啟邀請連結。登入後先送出帶碼的 `join`，成功後清除邀請碼，再以成員身分讀取房間。Room 在 lifecycle 登記前後及寫入時檢查邀請。首次成功加入時，將已驗證的 email 和角色寫入邀請名單，並一併更新開啟紀錄與投影。已具權限的帳號維持原角色。重新產生、撤銷或過期不改變已授予的個別權限。

擁有者移除成員時，該 email 不可再使用當前邀請碼。重新產生連結或直接邀請可恢復存取權。自行離開者可透過仍有效的連結再次加入。Viewer 離開後使用同一組 editor 連結最多仍為 viewer，避免繞過擁有者的降權。刪除帳號會撤回個別授權。同信箱重新註冊仍受舊碼的移除與降權限制，限制表只保存依該碼和正規化信箱計算的摘要與權限上限。直接重新邀請會清除該 email 的移除限制，舊碼的限制在換碼、撤銷或到期後清除。

部署時建議 Worker 先上線，回滾先回退 Web。新版 Web 使用 `x-drawstuff-invite-links: 1` 請求新版管理回應。舊 Worker 忽略此標頭，Web 收不到 `inviteLink` 欄位時不開放產生連結。新 Worker 對舊 Web 保留原回應格式。兩端都更新後才能建立及兌換新邀請，回滾期間請保留已寄出的連結，待新版恢復後再開啟。

### 權限檢查

每次檢查依序計算有效角色：

1. 房間已結束或已被拒絕 → 無權限；initializing 房間只有 owner 可進。
2. 擁有者 → `owner`。
3. 在邀請名單上的 email → 邀請角色與一般存取權角色取較高者。
4. 一般存取權（`linkRole`）為 `viewer`／`editor` → 該角色；`none` → 無權限。

未帶邀請碼的 `join` 只記錄誰開啟過（subject、email、lifecycle version、`last_joined_at`），供列表與「已加入」顯示，從不寫入角色。Room 指令：`create`、`join`、`set-invite-link`、舊版 `set-link-role`、`set-label`、`allow-email`、`remove-email`、`complete-initialization`、`cancel-initialization`、`end-room`、`leave`。`remove-email` 刪除該邀請列（舊版一般存取權開放時對方仍可用連結進入），且不需 adapter 註冊，web 暫時不可用時仍能收回權限。`leave` 刪除自己的邀請列與開啟紀錄，也用來從「透過連結開啟過的」列表手動移除。`set-label` 只限擁有者，改名不影響權限、不推進 storage epoch；新名稱隨擁有者的帳號投影寫入 Neon 的房間列，其他人的列表與編輯器標籤讀同一列。

權限變動後線上連線立即重算：失去存取權以 `membershipRevoked` 關閉，仍有存取但角色改變以 `roleChanged`（4015，client 重連取得新角色）關閉，房間結束以 `roomEnded` 關閉。

房間可不關聯 scene，使用 initializing／ready／ended 狀態。Active 房間不因保留期自動結束；ended 房間依清理寬限期回收。Join proof 的到期時間與房間保留無關。Owner 專用初始化入口確認快照及宣告附件後才能 ready；一般成員不得繞過初始化。重試保留相同 operation ID，取消／退休後晚到 finalize 不得復活房間。Web 建房拒絕任何用過的 roomId，因為 DO 結束後不保留墓碑：不同建立操作、已結束的房間（連原建立操作的重試也拒絕），以及只剩 creation fence 的 roomId；房間仍進行中時，原建立操作的重試照常冪等通過。

邀請名單信箱只 trim／lowercase，不消除 dot／plus；可加入尚未註冊的信箱。信箱與比較鍵屬服務端 metadata，不得寫入 logs／analytics。

## 保存與撤權

`authRevision` 是房間授權版本，`authorityEpoch` 是持久儲存 fence，snapshot revision 是內容版本；不能互相替代。只有可能收回權限的變更才推進 epoch（fence）：一般存取權收窄、編輯邀請降為檢視、移除邀請、離開、結束房間；過期 epoch 的寫入以 `epoch-mismatch` 拒絕。

撤權先在 DO 本地阻擋活動，再確認外部儲存屏障；未確認時為 pending，只有完成協定才能表示 enforced。投影落後是 projectionPending，不得用來繞過權限。

Snapshot 以 binary 明文編碼傳輸，每房間一列並帶 checksum。寫入／取消／fence 依同房間 PostgreSQL row lock 排序，去重結果與快照同交易 commit，expectedRevision 拒絕覆蓋新版。重送保留原 metadata／checksum／內容；reset 保留 revision 高水位。DO 僅保存小型操作 metadata／結果，不暫存完整畫布。回應遺失可查詢原操作；無 payload 的未完成操作必須能由 fence 終止。

「已保存」必須是當前修改及附件已獨立確認持久成功，不能以 socket ACK、pending、上傳 attempt 結束或個人副本成功替代。細節見 [儲存 UX 契約](collaboration-storage.md) 與 [ADR-0006](../adr/0006-collaboration-storage-barrier.md)。同一 session 可重連與重送離線修改，但未保存時關閉／reload 不保證保留。

附件是 UploadThing public 明文物件，暴露程度與個人場景圖片相同；撤權拒絕新的索引／上傳／finalize，無法收回已知 URL 或下載副本。接受範圍見 [ADR-0005](../adr/0005-public-collaboration-assets.md)。維持 UploadThing 免費方案／sea1，未授權升級或搬移。

## 房間列表

列表分兩區，由 DO 投影到 Neon：「我擁有的與受邀的」（`section: "mine"`）與「透過連結開啟過的」（`section: "link"`）。帳號投影以 subject 為鍵、帶 `access`（`owned`／`invited`／`link`）；邀請投影（`collaboration_room_invite`，adapter 指令 `project-invite`）以正規化 email 為鍵，讓尚未開啟過的邀請也出現在列表。同一房間的帳號列與邀請列以較新的 `projectionVersion` 決定是否列出、列在哪一區。失去存取權、離開或房間結束時投影為 tombstone。帳號投影另帶 `openedAt`（該帳號的 `last_joined_at`，存為 `collaboration_room_member.last_opened_at`），列表顯示最後開啟時間；舊事件沒有這個欄位時保留已存的值。列表另顯示擁有者名稱（受邀或透過連結時）與來源場景名稱（只給擁有者，因為場景是他的個人內容）；分享對話框的成員以帳號名稱加 email 顯示，沒有名稱時只顯示 email，名稱只回給已能看到成員 email 的擁有者。

## 資源釋放

- Room DO 的 durable 工作從第一次排程起 24 小時仍未送達即放棄（log `authority.work_abandoned`），本地紀錄收成終態，不聲稱遠端已完成。`CollaborationLifecycle` 的退場工作不丟棄但也不無限重試：從開始起超過 1 小時仍在失敗時至多每小時記一次 `lifecycle.retirement_stuck`（error），超過 24 小時後失敗重試間隔由 1 分鐘上限改為 1 小時，滿 7 天暫停（`lifecycle.retirement_parked`）：工作保留、不再排程，直到 admin 在異常區塊重新觸發（開始新的 7 天窗口）。一個卡住的退場總共最多約 1,600 次喚醒。
- 帳號退場時，Lifecycle 在凍結時取得帳號 email（正規化），列舉房間時除了 registration 也納入 Neon 邀請投影中仍有效的房間；各 Room 退場時同時把該 email 從邀請名單移除並撤回列表列，所以同 email 的新帳號不繼承任何邀請。這一步可重複執行。邀請既有帳號時，web 在轉送 `allow-email` 前先鎖住該帳號的 lifecycle 紀錄（與退場凍結同一把鎖）：未凍結就寫一筆該帳號在此房間的 registration，已凍結就拒絕；所以凍結前的每個邀請都已登記、退場一定列舉得到，不依賴最終一致的邀請投影。帳號在刪除前仍會再完整列舉一次（若凍結時沒取得 email，會重新凍結取得）。
- Room 的開啟紀錄（`authority_members`）上限 256：新的人加入而已滿時，淘汰最久沒開啟、非受邀的連結訪客紀錄並撤回其列表列；擁有者與受邀者不淘汰。
- 等待型重試也有上限：已結束房間的 cleanup 等 fence 時以失敗退避（最長 60 s）而非每秒輪詢；投影佇列滿時不另排 1 秒計時器；重複的退場會補排已被放棄的 fence。alarm handler 在 runtime 重試用完後的備援 alarm 由 1 分鐘指數拉長到 1 小時，連續 30 次（約 1 天）後停止並記 `alarm.given_up`，之後任何會 commit 工作的請求都會重新排程。
- 房間結束且 fence、cleanup 都已送達（或放棄）、沒有連線與進行中的 RPC 時，DO `deleteAll()` 並清除 alarm（log `room.storage_released`）；從未建立成功的房間同樣不留儲存。
- 完成的 Lifecycle 退場物件保留 1 小時後釋放；之後遲到的 `begin` 會冪等重跑。
- 房間結束後 Neon 只保留房間列（`status='ended'`、清空名稱）與 creation fence，用來拒絕 roomId 重用；成員／邀請投影、投影墓碑、操作紀錄與退場登記都刪除。註冊、建立父紀錄、storage fence、cleanup 與回收以 roomId advisory lock 序列化。

## 帳號與 scene 退休

Lifecycle DO 按主體協調退休，先凍結登記與授權、確認撤權／儲存屏障，再允許 parent deletion／cascade。本人、管理員與 scene 刪除入口走同一協定，沒有直接 cascade 旁路。缺少 source scene 的房間也必須登記並可退休。

原 request 消失後 durable alarm 繼續工作；結果以 operation ID 查詢，late proof／callback／write／rejoin 不得復活被退休主體。個人場景、分享、發布與 Library 的生命週期仍須與共編隔離。

## 驗證分層與後續使用

- 本機產品／React hook：重連狀態機、離線收斂、保存狀態、沒有權限等 UI 分支。
- PGlite／Worker runtime：SQL 行為、DO／alarm／WebSocket 與協定。
- 真實多連線 PostgreSQL（L2″）：鎖、fence 與並行競態；不得以 mock 取代。
- 正式環境（L3）：真實 provider、部署後流程、多裝置、延遲、跨日、閒置與成本；本機測試不能替代。

### 分支證據對照（2026-10-11）

本機證據指現行自動測試；「正式」欄只計已部署環境的紀錄。10/8 的正式紀錄（[collaboration reset runbook](../deployment/collaboration-reset/README.md)）在 protocol 6 取得。protocol 7 上線後的正式證據是 `cf:smoke` 與 [部署 runbook](../operations/collaboration-do-deployment.md) §6 第 10 步的瀏覽器驗收：建房與重開、一般存取權、邀請／移除／重新邀請、結束房間；下表各分支的邊界情況不在其中。

| 分支                                               | 本機證據                                                                                                                                                                                                                                      | 正式證據                                                                         |
| -------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------- |
| initializing（只允許 owner、逾時結束、取消後晚到） | `authority-foundation`、`asset-entry`、`snapshot-entry`、`room-delivery` 的 initialization 案例                                                                                                                                               | 只有 owner 初始化到 ready 的正常路徑                                             |
| NULL-scene 房間的登記與退休                        | `lifecycle-entry`、`collaboration-lifecycle-adapter`、`collaboration-authority-schema`                                                                                                                                                        | `--retire-account` 的房間沒有 scene（protocol 6）                                |
| 投影亂序與刪除後晚到                               | `collaboration-projection-adapter`、`authority-foundation`、`room-delivery`；真實 PostgreSQL 的投影與父項刪除排序                                                                                                                             | 退休後晚到的 callback／寫入／重新加入遭拒（protocol 6）；沒有晚到投影            |
| 最大 payload                                       | 最大合法快照往返、超限拒絕（`snapshot-entry`、`collaboration-snapshot-http`、`asset.test.ts`）                                                                                                                                                | 最大合法快照往返（protocol 7 `cf:smoke`）；沒有超限拒絕或 Vercel body 上限       |
| queue 安全預算                                     | `authority-foundation` 的 reserve 案例、P0 原型                                                                                                                                                                                               | 無                                                                               |
| generation／epoch 輪替                             | `room-lifecycle` 的新 cohort、`ordering`、`asset-entry` 的 epoch fence；真實 PostgreSQL 的 fence                                                                                                                                              | 撤權後舊 epoch 保存仍被隔離（protocol 6）                                        |
| 未到期 presign 的晚到上傳                          | `asset-entry`、`collaboration-asset-authority`；真實 PostgreSQL 的 unknown callback                                                                                                                                                           | 退休與撤權後的真實晚到 callback 回 `unknown` 並進 deferred cleanup（protocol 6） |
| 缺少 lifecycle row 的首次建立競態                  | 真實 PostgreSQL `actual PostgreSQL first lifecycle inserts`：登記與邀請一側（並行首建、freeze 先 commit、首建 rollback、scene 來源），以及退休一側（`retirementIntent` 沿用首建 row 與既有 operation、scene freeze 等待帳號首建並列舉其登記） | 無（2026-10-08 的退休重測不涵蓋所有首建排序）                                    |

真實 PostgreSQL 測試由 `pnpm collab:adapters` 以拋棄式 Docker Postgres 執行，不在 `pnpm check` 或 CI 內，修改鎖或 lifecycle 路徑時須手動執行。

已通過的測試證據及尚未證明的限制以 runbook 與後續 plan 為準。Plan 21 的存取、列表與明文儲存仍須完成其驗收矩陣的正式使用流程驗收。
