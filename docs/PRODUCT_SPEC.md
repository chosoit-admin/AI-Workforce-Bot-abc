# Product Specification & Business Rules

> **Mục đích tài liệu:** Cung cấp quy tắc nghiệp vụ chuẩn cho **QC AI Agent** đối chiếu khi phân loại (Triage) Bug Report.

## 1. Tổng quan sản phẩm
- **Tên hệ thống:** [AI-Workforce-Bot-abc]
- **Mô tả ngắn:** [Mô tả 2-3 câu về chức năng cốt lõi của hệ thống]
- **Đối tượng người dùng:** [Admin, End-user, Merchant...]

## 2. Quy tắc nghiệp vụ cốt lõi (Core Business Rules)

### Module 1: Xác thực & Phân quyền (Auth & Permissions)
- **BR-AUTH-01:** Phiên đăng nhập (JWT Access Token) hết hạn sau `60 phút`. Refresh Token có hiệu lực `7 ngày`.
- **BR-AUTH-02:** Tài khoản nhập sai mật khẩu quá `5 lần` liên tiếp sẽ bị khóa tạm thời trong `15 phút` và trả về mã lỗi `HTTP 429` (Đây là tính năng bảo mật, **không phải lỗi**).

### Module 2: Giỏ hàng & Thanh toán (Cart & Checkout)
- **BR-CART-01:** Mỗi đơn hàng chỉ được áp dụng tối đa `01` mã giảm giá (Promo Code).
- **BR-CART-02:** Nếu giá trị đơn hàng bằng `0` sau khi áp dụng voucher, hệ thống bỏ qua cổng thanh toán bên thứ 3 và xác nhận đơn hàng thành công trực tiếp.
- **BR-CART-03:** Mọi lỗi dữ liệu đầu vào từ phía client (thiếu trường, sai định dạng, voucher hết hạn) bắt buộc trả về `HTTP 400 Bad Request` kèm JSON `{ "error_code": "...", "message": "..." }`. Tuyệt đối không để phát sinh `HTTP 500`.

### Module 3: [Tên Module khác của bạn]
- **BR-MOD-01:** [Điền quy tắc nghiệp vụ...]

## 3. Tiêu chuẩn đánh giá mức độ nghiêm trọng (Severity Matrix)
QC AI Agent sử dụng bảng này để gán nhãn `severity:*`:
- **Critical:** Sập hệ thống, lỗi thanh toán, rò rỉ dữ liệu, không thể đăng nhập diện rộng (`HTTP 500` trên luồng chính).
- **High:** Tính năng chính bị hỏng nhưng có cách xử lý tạm (workaround), sai lệch tính toán tiền/dữ liệu.
- **Medium:** Lỗi giao diện ảnh hưởng trải nghiệm, thông báo lỗi hiển thị sai ngữ cảnh nhưng không chặn luồng nghiệp vụ.
- **Low:** Lỗi chính tả, lệch alignment nhỏ, cải tiến UX.

HTTP 500 có thể tái hiện và chỉ xảy ra khi nhập voucher không hợp lệ hoặc đã hết hạn được xếp mức **High**. Chỉ xếp mức **Critical** khi có thêm bằng chứng đáp ứng tiêu chí Critical ở trên.
