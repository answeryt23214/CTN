# SWE 产线启动包装：补全 git/node/docker 的 PATH（沙箱会话默认 PATH 缺这些），再调主入口。
# 用法：pwsh -File run-swe.ps1 --verify --run verify-20261210
#       pwsh -File run-swe.ps1 --indices 26 --run 名字
$env:Path = "D:\Git\cmd;D:\node;C:\Program Files\Docker\Docker\resources\bin;" + $env:Path
Set-Location $PSScriptRoot
& D:\node\node.exe run-swe.mjs @args
exit $LASTEXITCODE