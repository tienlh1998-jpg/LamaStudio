# LamaStudio MCP Security

- Cầu nối chỉ gọi 127.0.0.1, không đi theo redirect. Dịch vụ dùng bearer token với độ dài tối thiểu 32 ký tự và kiểm tra danh sách cấp quyền riêng cho source, project, album và reference.
- Tool chỉ nhận ID và effect đã đăng ký. Các thao tác phân tích, render và adoption có kiểm tra revision. Kiểm tra đường dẫn trên server trước khi đọc file. Symlink, junction, file hard link và đường dẫn thoát workspace bị từ chối. Audio decoder giới hạn giao thức và các demuxer media tự chứa.
- Kiểm thử bao gồm thiếu token, source ngoài phạm vi, ID traversal, junction, hai yêu cầu đồng thời dùng cùng request ID, revision conflict, job không thuộc MCP và adoption trước/sau khi duyệt.
- Mỗi lần render chỉ có một job xử lý trong ứng dụng. MCP giữ tối đa 200 job gần đây để kiểm tra phạm vi và 200 request ID trong bộ nhớ. Khởi động lại sẽ xóa các cache và yêu cầu duyệt chưa xử lý. Nhật ký JSON trên stdout ứng dụng gồm tool, trạng thái, timestamp và ID liên quan, không ghi token.
- Agent gửi yêu cầu duyệt. Người dùng mở Nguồn nhạc và bấm Duyệt master trên đúng version. Trạng thái approved được lưu trong SourceStore. Adoption xác minh lại dưới khóa cập nhật của source.
- Phạm vi bảo vệ dành cho client MCP và dữ liệu workspace được quản lý bởi ứng dụng. Các tiến trình khác cùng tài khoản Windows có thể có quyền sửa file hay gọi UI trực tiếp. Kiểm tra đường dẫn không cung cấp sandbox hệ điều hành hoặc bảo vệ khỏi tiến trình cục bộ thay file đồng thời.
- Mã lỗi gồm INVALID_INPUT, UNAUTHORIZED, FORBIDDEN, NOT_FOUND, CONFLICT, INVALID_ASSET, RESOURCE_LIMIT và INTERNAL_ERROR. Kiểm tra trạng thái job sau khi hủy. Đổi revision trước khi thử lại lỗi CONFLICT.

## v0.4 internal QA checkpoint

The local audit records validated MCP paths and selected durable version transitions. Restart validation covers retained records and approvals. Interrupted audit/job reconciliation remains a release blocker.
