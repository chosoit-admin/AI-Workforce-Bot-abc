# System Architecture & Codebase Map

> **Mục đích tài liệu:** Bản đồ định vị mã nguồn giúp **Dev AI Agent** xác định nhanh các file liên quan khi phân tích Root Cause và tạo Pull Request.

## 1. Tech Stack tổng quan
- **Language / Runtime:** [VD: TypeScript / Node.js v20]
- **Framework:** [VD: Express / NestJS / Next.js]
- **Database & ORM:** [VD: PostgreSQL + Prisma / Mongoose]
- **Testing Framework:** [VD: Jest / Vitest]

## 2. Cấu trúc thư mục mã nguồn (Directory Map)
```text
src/
├── config/             # Biến môi trường, cấu hình DB, Redis, Third-party keys
├── controllers/        # Tiếp nhận HTTP Request, validate input cơ bản, gọi Service
├── services/           # Chứa toàn bộ Business Logic cốt lõi (Nơi thường phát sinh bug nghiệp vụ)
├── repositories/       # Truy vấn trực tiếp Database / ORM models
├── middlewares/        # Auth guard, Error handler tập trung, Rate limiter
├── utils/              # Các hàm helper dùng chung (format tiền tệ, ngày giờ, logger)
└── types/              # Định nghĩa TypeScript interfaces & DTOs
tests/
├── unit/               # Unit tests tương ứng với từng file trong src/services/
└── integration/        # API endpoint tests