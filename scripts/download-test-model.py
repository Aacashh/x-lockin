import requests,hashlib,concurrent.futures,time
from pathlib import Path
root=Path('.model-cache');root.mkdir(exist_ok=True)
base='https://huggingface.co/Steven10429/laya-typed-decisions-webgpu-q4/resolve/7cabf76b9b6ef9e063a08ef95aaaeadff4e03c1a/'
files=['encoder.onnx','encoder.onnx.data','head.onnx','head.onnx.data','tokenizer.json','rl_agent_config.json']
def download(name):
 path=root/name
 if path.exists():return name,path.stat().st_size,'exists'
 response=requests.get(base+name,stream=True,timeout=(30,120));response.raise_for_status()
 with path.with_suffix(path.suffix+'.partial').open('wb') as f:
  for chunk in response.iter_content(1024*1024):f.write(chunk)
 path.with_suffix(path.suffix+'.partial').replace(path)
 return name,path.stat().st_size,hashlib.file_digest(path.open('rb'),'sha256').hexdigest()
with concurrent.futures.ThreadPoolExecutor(max_workers=3) as pool:
 for result in pool.map(download,files):print(result,flush=True)
