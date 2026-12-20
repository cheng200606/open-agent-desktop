$ErrorActionPreference='Stop'
$model='D:\ProfessionalSoftware\Ollama\model\blobs\sha256-2bada8a7450677000f678be90653b85d364de7db25eb5ea54136ada5f3933730'
& D:/ProfessionalSoftware/Ollama/llama/llama-server.exe -m $model -c 65536 --override-kv qwen2.context_length=int:65536 --rope-scaling yarn --rope-scale 2 --yarn-orig-ctx 32768 --cache-ram 1024 -t 10 --jinja --port 18541 --host 127.0.0.1 -a qwen2.5-7b -np 1 --temp 0


