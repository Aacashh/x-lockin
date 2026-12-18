# Optional native CPU example

The Rust CLI accepts two comma-separated lists of pretokenized BERT WordPiece IDs. Use the tokenizer and vocabulary that match your local model. It adds CLS (101), SEP (102), segment IDs and an attention mask, then prints the raw logit. It rejects pairs longer than 512 tokens including special tokens.

The C++ bridge expects a local ONNX model with int64 inputs named `input_ids`, `attention_mask` and `token_type_ids`, each shaped [1, sequence]. The single output must be float32 logits shaped [1, 1]. The bridge uses the CPU execution provider.

## Linux build and test

Requirements are a C++17 compiler, Rust, and an existing ONNX Runtime C++ SDK with headers and shared library. Set `ORT_ROOT` to its directory. No packages are fetched by these commands.

```sh
export ORT_ROOT=/path/to/onnxruntime
export LD_LIBRARY_PATH="$PWD/scripts/native/build:$ORT_ROOT/lib${LD_LIBRARY_PATH:+:$LD_LIBRARY_PATH}"
mkdir -p scripts/native/build
g++ -std=c++17 -O2 -fPIC -shared scripts/native/inference.cpp \
  -I"$ORT_ROOT/include" -L"$ORT_ROOT/lib" -lonnxruntime \
  -o scripts/native/build/libxlockin_native.so
rustc --edition=2021 scripts/native/main.rs -L native=scripts/native/build \
  -o scripts/native/build/xlockin-native
rustc --edition=2021 --test scripts/native/main.rs -L native=scripts/native/build \
  -o scripts/native/build/unit-tests
scripts/native/build/unit-tests
scripts/native/build/xlockin-native /path/to/model.onnx 2023,2003 2023,2003,1037,3185
```

The example IDs are illustrative. Supply IDs valid for the model vocabulary. The CLI loads the model once per invocation and exits after one score. It has no network or HTTP interface.
