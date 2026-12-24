# Chia sẻ dự án cho thành viên — thiết kế

Ngày: 2026-12-24 · Nhánh: `feat/project-sharing`

## Mục đích

Chủ máy (admin) muốn cho 1–2 người thân dùng CloudCLI trên máy mình, mỗi người
chỉ làm việc trong những dự án được chia sẻ. Người thân vào qua Tailscale.

Mục tiêu là **chống xoá/sửa nhầm**, không phải bảo mật chống người cố tình phá:
người thân không vô tình sửa hay xoá dự án khác, file ngoài thư mục dự án, hay
cấu hình của chủ máy.

## Mục tiêu

- Admin tạo, khoá, đổi mật khẩu, xoá tài khoản thành viên ngay trong Settings.
- Admin chọn dự án nào chia sẻ cho thành viên nào (một thành viên có thể có
  nhiều dự án, một dự án có thể chia cho nhiều thành viên).
- Thành viên chỉ thấy các dự án được chia sẻ, cùng phiên, file, git của chúng.
- Claude trong phiên của thành viên làm việc trơn tru trong thư mục dự án và
  không sửa được file ngoài thư mục đó bằng công cụ sửa file.
- Những chức năng có thể phá hỏng máy hoặc cấu hình bị tắt với thành viên.

## Không làm

- Cô lập thật ở mức hệ điều hành (tài khoản Windows riêng, container, WSL
  sandbox). Lệnh terminal mà thành viên tự bấm cho phép vẫn có thể ghi ra
  ngoài; chấp nhận vì người dùng là người thân.
- Thành viên tự tạo dự án, clone repo, hay tự đăng ký tài khoản.
- Tài khoản Claude riêng cho thành viên: mọi phiên dùng chung gói Claude của
  chủ máy.
- Tách lịch sử theo người trong cùng một dự án.

## Không được xảy ra (anti-goals)

- Tài khoản chủ máy hiện tại bị đổi quyền hay mất dữ liệu khi nâng cấp.
- Chủ máy bị hạn chế bất cứ gì so với hôm nay.
- Thành viên làm hỏng được CloudCLI chung: đổi MCP, plugin, đăng nhập Claude,
  cài đặt, tự cập nhật server.

## Ràng buộc đã biết

- Server Express + SQLite (`~/.cloudcli/auth.db`), JWT chứa `{userId, username}`;
  `req.user` hiện không có vai trò. Đăng ký bị chặn từ người thứ hai
  (`server/modules/auth/auth.service.ts:70`).
- Bảng `projects` và `sessions` không có cột người dùng; dự án được tạo tự động
  khi quét `~/.claude/projects`.
- Trên Windows thường, Claude Code không có sandbox cho lệnh terminal; setting
  `permissions.blockWritesOutsideWorkingDirectories` (Claude Code ≥ 2.1.314,
  máy đang có 2.1.356) chặn công cụ sửa/ghi file ra ngoài thư mục làm việc ở mọi
  chế độ quyền, nhưng không chặn Bash.
- Kênh `/ws` (chat) lấy `cwd` từ client trước rồi mới tới `session.project_path`
  (`chat-websocket.service.ts:338`). Kênh `/shell` không biết người dùng là ai.
- Backend phải theo `.agents/skills/backend-module-standards`, frontend theo
  `.agents/skills/frontend-module-standards`.

## Các cách đã cân nhắc

1. **Vai trò "thành viên" trong CloudCLI + chặn của Claude Code (đã chọn).**
   Server kiểm tra quyền theo dự án; phiên Claude của thành viên bị khoá chế độ
   Accept Edits và bật `blockWritesOutsideWorkingDirectories`. Đủ cho mục tiêu
   chống nhầm, không phải dựng hạ tầng mới.
2. Như (1) nhưng chạy Claude của thành viên trong WSL2 có sandbox: chặn được cả
   lệnh terminal, đổi lại phải cài/đăng nhập Claude trong WSL và đổi đường dẫn.
   Thừa so với mục tiêu; để dành nếu sau này cần chặt hơn.
3. Chạy một bản CloudCLI thứ hai cho người thân: không giới hạn được gì (vẫn có
   Shell và duyệt cả ổ đĩa). Loại.

## Thiết kế

### Dữ liệu

- Thêm cột `users.role TEXT NOT NULL DEFAULT 'admin'`. Mọi tài khoản đã có trở
  thành `admin`; tài khoản admin tạo ra trong Settings mang `role = 'member'`.
- Thêm bảng `project_members(user_id, project_id, created_at)`, khoá chính
  `(user_id, project_id)`, xoá theo khi xoá user hoặc project.
- `req.user` (HTTP) và `request.user` (WebSocket) mang thêm `role`, đọc từ DB
  mỗi lần xác thực (không nhét vào JWT, để đổi vai trò/khoá tài khoản có hiệu
  lực ngay ở request kế tiếp).

### Quản lý thành viên (chỉ admin)

- API mới dưới `/api/members` (module mới `server/modules/members/`): liệt kê,
  tạo (username + mật khẩu, cùng luật độ dài như đăng ký), khoá/mở khoá, đặt lại
  mật khẩu, xoá, và đặt danh sách dự án chia sẻ cho một thành viên.
- Đăng ký công khai (`/api/auth/register`) vẫn chỉ dùng cho lần thiết lập đầu.
- Settings của admin có tab mới **Thành viên**: danh sách thành viên; mỗi người
  có nút khoá, đặt lại mật khẩu, xoá, và danh sách dự án đánh dấu để chia sẻ.

### Thành viên thấy và làm được gì

Một hàm kiểm tra dùng chung, `canAccessProject(user, projectId | projectPath)`:
admin luôn được; thành viên chỉ được khi dự án nằm trong `project_members`.
Phiên được quy về dự án qua `sessions.project_path`.

| Khu vực | Thành viên |
|---|---|
| Danh sách dự án, phiên, tìm kiếm, phiên đang chạy/gần đây/ghim/lưu trữ | Chỉ của dự án được chia sẻ |
| Chat với Claude trong dự án được chia sẻ | Được (tạo phiên mới, tiếp tục phiên có sẵn, kể cả phiên của admin trong dự án đó) |
| File tree của dự án | Xem, sửa, tạo, đổi tên, tải lên; **không xoá** |
| Git panel | Xem, stage, commit, pull, push; **không** discard thay đổi, reset, xoá nhánh, xoá worktree |
| Đổi tên / gắn sao dự án | Không |
| Xoá / lưu trữ dự án, xoá phiên | Không (chỉ admin) |
| Tạo dự án, clone, duyệt ổ đĩa, tạo thư mục bất kỳ | Không |
| Tab Shell, terminal đăng nhập provider | Không |
| Browser của CloudCLI | Không |
| Settings: MCP, plugin, đăng nhập/cập nhật CLI, model, quyền Claude, API key, credentials, Browser, cập nhật hệ thống | Không; thành viên chỉ còn phần cá nhân (giao diện, giọng nói, thông báo, đổi mật khẩu của mình) |
| Agent API (`/api/agent`), API key ngoài | Không |
| Taskmaster, slash command, skills của dự án được chia sẻ | Được, nhưng chỉ trong dự án đó |

Chặn ở server, không chỉ ẩn ở giao diện:

- Route theo dự án/phiên gọi `canAccessProject` và trả 403 khi không được.
- Route toàn cục/nguy hiểm được bọc bằng một middleware `requireAdmin`.
- Route nhận đường dẫn tuyệt đối từ client (`commands/list`, MCP/skills
  `workspacePath`, `POST /providers/sessions`) với thành viên: đường dẫn phải là
  `project_path` của một dự án được chia sẻ.
- Kênh `/shell` nhận thêm thông tin người dùng và từ chối thành viên.
- Kênh `/plugin-ws/*` và `/assistant-ws` từ chối thành viên.

Giao diện ẩn những gì thành viên không dùng được (tab Shell, Browser, nút tạo /
xoá dự án, các tab Settings của admin, nút xoá trong file tree và git). Nếu bấm
được cũng chỉ nhận 403 với thông báo dễ hiểu.

### Phiên Claude của thành viên

Khi người gửi là thành viên, server ghi đè lựa chọn của client:

- `cwd` luôn là `session.project_path` (bỏ qua `options.cwd` của client).
- Chế độ quyền luôn là `acceptEdits`; `skipPermissions`/`bypassPermissions`,
  `auto`, `plan` bị bỏ qua. Menu chọn chế độ bị khoá ở Accept Edits.
- Thêm vào `sdkOptions.settings.permissions`:
  `blockWritesOutsideWorkingDirectories: true`.
- Không truyền `--chrome` dù `CLAUDE_IN_CHROME=1`.
- **Dùng chung cấu hình Claude của chủ máy** (chủ máy đã chọn): phiên thành viên
  vẫn nạp `settingSources = ['project', 'user', 'local']` và MCP từ
  `~/.claude.json` như phiên admin. Nghĩa là Claude của thành viên có MCP của chủ
  máy (kể cả mail, `cloudcli-browser`), plugin/skill/hook, và các quy tắc "luôn
  cho phép" ở mức user (lệnh khớp quy tắc sẽ không hiện hộp xin phép). Chỉ phần
  cấu hình Browser/Chrome trên giao diện CloudCLI bị tắt với thành viên.
- Hộp xin phép (lệnh terminal, v.v.) vẫn hiện cho chính thành viên duyệt, trừ
  những lệnh khớp quy tắc "luôn cho phép" của chủ máy.
- Bỏ qua `toolsSettings` (allowedTools/disallowedTools/skipPermissions) do
  client gửi; "luôn cho phép" bấm trong một phiên chỉ có hiệu lực trong phiên đó
  như hôm nay. *(quyết định của người viết)*
- Chỉ dùng provider Claude: server từ chối Codex/Cursor/OpenCode với thành
  viên, giao diện ẩn bộ chọn provider. Các chốt chặn ở trên chỉ có cho Claude.
  *(quyết định của người viết)*

Phiên của admin giữ nguyên như hôm nay.

### Worktree và thông báo *(quyết định của người viết)*

- Thành viên không tạo, mở hay gộp worktree. Worktree nằm ngoài thư mục dự án
  và là một dự án riêng, nên chia sẻ nó sẽ kéo theo thay đổi mô hình quyền.
- Admin vẫn nhận mọi thông báo và cập nhật như hôm nay. Thành viên chỉ nhận
  thông báo đẩy và cập nhật trực tiếp (session upsert, running sessions) của
  phiên thuộc dự án được chia sẻ. Trợ lý (`/assistant-ws`) không dành cho thành
  viên.

### Sửa kèm

- Menu chọn chế độ quyền đang hiện mô tả của Codex cho mọi provider
  (`ComposerPermissionMenu.tsx:164`). Thêm mô tả riêng cho Claude, đúng với
  cách Claude chạy trên máy (Accept Edits: sửa file trong dự án tự động, lệnh
  terminal vẫn hỏi, không có sandbox).

## Để người làm tự quyết

- Cách cụ thể gắn `requireAdmin` vào từng router (bọc cả router hay từng route).
- Tên và vị trí i18n key; tiếng Anh là mặc định, có bản tiếng Việt cho tab mới.
- Cách quy route git/file-tree về hành động "xoá" (danh sách endpoint chính xác).

## Kiểm thử

- Test đơn vị cho `canAccessProject`, `requireAdmin`, migration (tài khoản cũ
  thành admin), API `/api/members`, và việc ghi đè tuỳ chọn Claude cho thành
  viên (cwd, chế độ quyền, `blockWritesOutsideWorkingDirectories`, không chrome).
- Test route: thành viên nhận 403 ở dự án không được chia sẻ, ở route admin, ở
  `/shell`; admin không bị ảnh hưởng.
- Kiểm tra tay trên trình duyệt: admin tạo thành viên, chia sẻ một dự án, đăng
  nhập bằng thành viên trên cửa sổ ẩn danh, chỉ thấy dự án đó, chat được, Claude
  không sửa được file ngoài dự án.
