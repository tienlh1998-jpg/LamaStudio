export function modelCapability(health, model) {
  if (!health) return { ready: false, message: 'Chưa đọc được trạng thái ONNX.' };
  if (health.optionalOnnx === 'DISABLED') {
    return { ready: false, message: 'ONNX đang tắt trong cấu hình local. Cài model riêng không bật được runtime.' };
  }
  if (health.optionalOnnx === 'UNAVAILABLE') {
    return { ready: false, message: 'ONNX đã được bật trong cấu hình nhưng runtime không tải được. Kiểm tra runtime trên máy này.' };
  }
  if (health.optionalOnnx !== 'NOT_VERIFIED' || !health.providers?.length) {
    return { ready: false, message: 'Chưa xác định được khả năng chạy ONNX.' };
  }
  return health[model]
    ? { ready: true, message: 'ONNX tùy chọn · có model · chưa nghiệm thu.' }
    : { ready: false, message: 'ONNX đã bật nhưng thiếu model cho tác vụ này. Tính năng tùy chọn chưa nghiệm thu.' };
}
