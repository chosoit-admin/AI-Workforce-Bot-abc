#### 4. `docs/CODING_STANDARDS.md`
Tài liệu này đóng vai trò như "tech lead khó tính" ép **Dev AI Agent** viết code vá lỗi, đặt tên biến, xử lý ngoại lệ và viết kèm Unit Test đúng chuẩn trước khi mở Draft PR.

```markdown
# Coding Standards & PR Guidelines

> **Mục đích tài liệu:** Quy chuẩn bắt buộc dành cho **Dev AI Agent** khi sinh mã nguồn (Code Patch) và tạo Pull Request.

## 1. Quy tắc viết Code (Code Style & Safety)
- **Strict Null Checks:** Luôn kiểm tra giá trị `null` hoặc `undefined` trước khi truy cập thuộc tính lồng nhau (sử dụng Optional Chaining `?.` và Nullish Coalescing `??`).
- **Error Handling:** Không bao giờ nuốt lỗi (`catch (e) {}` rỗng). Mọi lỗi nghiệp vụ dự đoán được phải throw custom `AppError` với HTTP Status Code phù hợp (`400`, `401`, `403`, `404`), không để rơi xuống `500`.
- **Naming Conventions:**
  - Tên biến, tên hàm: `camelCase` (VD: `calculateDiscountAmount`)
  - Tên Class, Interface, Type: `PascalCase` (VD: `CartItemDTO`)
  - Tên hằng số: `UPPER_SNAKE_CASE` (VD: `MAX_LOGIN_ATTEMPTS`)
  - Tên file: `kebab-case` hoặc `dot.notation` theo cấu trúc hiện có (VD: `cart.service.ts`).
- **Scope Control (Quan trọng):** Chỉ sửa đổi những dòng code liên quan trực tiếp đến bug đang xử lý. Không tự ý refactor toàn bộ file hoặc đổi format các hàm không liên quan.

## 2. Quy chuẩn Unit Test
- Mọi bản vá lỗi (Bug Fix) **bắt buộc** phải đi kèm ít nhất `01` test case mới trong thư mục `tests/` tái hiện đúng kịch bản gây lỗi trước đó và chứng minh lỗi đã được khắc phục.
- Tên test case phải mô tả rõ điều kiện và kết quả mong đợi:
  `it('should throw 400 BadRequest when discount object is undefined', ...)`

## 3. Quy chuẩn Git Branch & Pull Request
- **Tên nhánh (Branch name):** `fix/issue-<số_issue>-<mô-tả-ngắn>` (VD: `fix/issue-42-null-discount-checkout`).
- **Tiêu đề PR:** `fix(<module>): <mô tả ngắn gọn bản vá> (#<số_issue>)`
- **Mô tả PR (PR Body) bắt buộc gồm:**
  1. Từ khóa liên kết tự động đóng Issue: `Closes #<số_issue>`
  2. **Root Cause:** Giải thích ngắn gọn nguyên nhân gốc rễ.
  3. **Changes Made:** Liệt kê các file đã sửa và lý do.
  4. **Verification:** Mô tả cách test đã thực hiện.