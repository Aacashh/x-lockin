#include <onnxruntime_cxx_api.h>
#include <array>
#include <cstdint>
#include <exception>
#include <memory>
#include <stdexcept>
#include <string>
#include <vector>

namespace {
thread_local std::string error;

struct Model {
  Ort::Env env{ORT_LOGGING_LEVEL_WARNING, "xlockin"};
  Ort::Session session{nullptr};
  std::string output;

  explicit Model(const char* path) {
    Ort::SessionOptions options;
    options.SetIntraOpNumThreads(1);
    options.SetGraphOptimizationLevel(GraphOptimizationLevel::ORT_ENABLE_ALL);
    session = Ort::Session(env, path, options);
    if (session.GetInputCount() != 3 || session.GetOutputCount() != 1)
      throw std::runtime_error("Expected three inputs and one output");
    Ort::AllocatorWithDefaultOptions allocator;
    output = session.GetOutputNameAllocated(0, allocator).get();
  }
};
}

extern "C" {
const char* xl_error() { return error.c_str(); }

void* xl_open(const char* path) {
  try {
    if (!path) throw std::runtime_error("Missing model path");
    return new Model(path);
  } catch (const std::exception& e) {
    error = e.what();
    return nullptr;
  }
}

int xl_run(void* handle, const int64_t* ids, const int64_t* types,
           size_t length, float* result) {
  try {
    if (!handle || !ids || !types || !result || length < 3 || length > 512)
      throw std::runtime_error("Invalid input");
    auto& model = *static_cast<Model*>(handle);
    const std::array<int64_t, 2> shape{1, static_cast<int64_t>(length)};
    std::vector<int64_t> mask(length, 1);
    auto memory = Ort::MemoryInfo::CreateCpu(OrtArenaAllocator, OrtMemTypeDefault);
    // ONNX Runtime borrows these buffers for the duration of Run.
    std::array<Ort::Value, 3> tensors{
      Ort::Value::CreateTensor<int64_t>(memory, const_cast<int64_t*>(ids), length, shape.data(), shape.size()),
      Ort::Value::CreateTensor<int64_t>(memory, mask.data(), length, shape.data(), shape.size()),
      Ort::Value::CreateTensor<int64_t>(memory, const_cast<int64_t*>(types), length, shape.data(), shape.size())
    };
    const char* names[]{"input_ids", "attention_mask", "token_type_ids"};
    const char* outputs[]{model.output.c_str()};
    auto values = model.session.Run(Ort::RunOptions{nullptr}, names, tensors.data(), tensors.size(), outputs, 1);
    auto info = values[0].GetTensorTypeAndShapeInfo();
    if (info.GetElementType() != ONNX_TENSOR_ELEMENT_DATA_TYPE_FLOAT ||
        info.GetShape() != std::vector<int64_t>{1, 1})
      throw std::runtime_error("Expected float32 logits [1,1]");
    *result = values[0].GetTensorData<float>()[0];
    return 0;
  } catch (const std::exception& e) {
    error = e.what();
    return -1;
  }
}

void xl_close(void* handle) { delete static_cast<Model*>(handle); }
}
