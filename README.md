# Kling Multi-Shot Bridge

通过 Chrome 扩展桥接外部 Python 脚本和 Kling AI 网页端，实现多镜头视频生成的自动化。

## 原理

```
Python 脚本 ←→ WebSocket (localhost:8765) ←→ Chrome 扩展 ←→ Kling AI 页面
                                                         ↓
                                               利用 Kling 自身的 axios 拦截器
                                               自动完成请求签名 (sig4 + kwpsec)
```

**为什么不直接用 API？**
Kling AI 网页端的 API 请求有三层安全签名：
1. `__NS_hxfalcon` URL 参数（sig4 签名，每个请求不同）
2. `kww` HTTP 头（kwpsec 设备指纹）
3. Cookie 中的 `kwssectoken` / `kwscode`

这些签名由 Kling 前端的混淆 JS 库（kws-6/kwf）在浏览器内部实时计算，无法在 Python 中复现。本方案通过 Chrome 扩展在浏览器内部执行 API 调用，让签名由 Kling 自己的代码完成。

## 目录结构

```
kling-multishot-bridge/
├── chrome-extension/     # Chrome 扩展
│   ├── manifest.json     # 扩展配置
│   ├── background.js     # 后台服务（WebSocket 服务端连接）
│   ├── content.js        # 内容脚本（在 kling.ai 页面内执行）
│   ├── popup.html        # 扩展弹窗（状态显示）
│   ├── icon48.png        # 图标
│   └── icon128.png       # 图标
├── python-client/        # Python 客户端
│   ├── kling_client.py   # 核心库
│   ├── example.py        # 示例脚本
│   └── requirements.txt  # Python 依赖
└── README.md             # 本文件
```

## 安装

### 1. 安装 Chrome 扩展

1. 打开 Chrome 浏览器，访问 `chrome://extensions/`
2. 开启右上角的 **开发者模式**
3. 点击 **加载已解压的扩展程序**
4. 选择 `chrome-extension/` 目录
5. 扩展安装后，图标会出现在工具栏，显示 "OFF"（等待连接）

### 2. 登录 Kling AI

1. 打开 https://kling.ai 并登录
2. 进入 https://kling.ai/app/video/new?ac=1
3. 确认页面正常加载，能看到视频生成界面

### 3. 安装 Python 客户端

```bash
cd python-client
pip install -r requirements.txt
```

### 4. 运行测试

```bash
python example.py
# 选择 1 (Connection Test)
```

如果一切正常，你会看到：
- Chrome 扩展图标变为 "ON"
- 终端输出：`✅ Chrome extension connected!`
- 获取到你的 Kling 用户信息

## 使用方法

### 基本用法

```python
from kling_client import KlingBridge

bridge = KlingBridge()
bridge.start_server()
bridge.wait_for_extension()

# GET 请求（不需要 sig4 签名）
user = bridge.api_call("GET", "/api/user/profile_and_features")
print(user)

# UI 操作
bridge.ui_action("input_prompt", text="A beautiful sunset over the ocean")
bridge.ui_action("click_multishot", custom=False)
result = bridge.ui_action("click_generate")
task_id = result["taskId"]

# 等待结果
result = bridge.ui_action("wait_for_result", taskId=task_id, maxWait=600)
print(f"Video URL: {result.get('videoUrl')}")
```

### 多镜头视频生成

```python
from kling_client import KlingMultiShotGenerator

generator = KlingMultiShotGenerator()
generator.connect()

result = generator.generate_multishot(
    prompt="A cinematic journey through a neon-lit cyberpunk city at night...",
    model="VIDEO 3.0",
    resolution="720p",
    aspect_ratio="16:9",
    audio=True,
    wait=True,
    max_wait=600,
)

if result.get("videoUrl"):
    print(f"🎉 {result['videoUrl']}")
```

### 自定义多镜头

```python
shots = [
    {"prompt": "Wide shot of mountains at dawn", "duration": 5},
    {"prompt": "Close-up of eagle soaring", "duration": 3},
    {"prompt": "Tracking shot through misty forest", "duration": 5},
]

result = generator.generate_custom_multishot(shots=shots, wait=True)
```

### 查询任务状态

```python
status = bridge.check_task_status("task_id_here")
print(status)
```

## 支持的 API 调用

| API | 方法 | 说明 | 需要签名 |
|-----|------|------|---------|
| `/api/user/profile_and_features` | GET | 用户信息 | ✅ 自动 |
| `/api/task/price` | POST | 查询价格 | ✅ 自动 |
| `/api/task/submit` | POST | 提交任务 | ✅ 自动 |
| `/api/task/status` | GET | 查询状态 | ✅ 自动 |
| `/api/task/resubmit` | POST | 重新提交 | ✅ 自动 |
| `/api/creation/v4/projects/default` | GET | 获取项目 | ✅ 自动 |
| `/api/creation/v4/projects/{id}/grid/op` | POST | 元素绑定 | ✅ 自动 |

## 支持的 UI 操作

| 操作 | 参数 | 说明 |
|------|------|------|
| `input_prompt` | `text` | 输入提示词 |
| `click_multishot` | `custom=False` | 点击 Multi-Shot / Custom Multi-Shot |
| `click_generate` | - | 点击 Generate，返回 taskId |
| `set_settings` | `settings={}` | 设置分辨率、宽高比等 |
| `get_page_state` | - | 获取当前页面状态 |
| `wait_for_result` | `taskId`, `maxWait` | 轮询等待视频生成完成 |

## 限制

1. **需要保持 Chrome 开着**：扩展和 Kling 页面必须保持运行
2. **Cookie 有效期**：如果 Kling 会话过期，需要重新登录
3. **并发限制**：当前设计是单任务串行，不支持并发提交
4. **元素绑定**：复杂的元素绑定操作（画框选区域）仍需要手动操作或进一步开发

## 故障排除

### 扩展显示 "OFF"

- 确认 Python 脚本正在运行（WebSocket 服务端在 localhost:8765）
- 点击扩展弹窗中的 "Reconnect" 按钮
- 检查浏览器控制台（F12）是否有错误

### API 调用返回 500 (MID.S4B)

- 说明签名验证失败
- 刷新 kling.ai 页面（让签名库重新初始化）
- 确保 kling.ai 页面处于已登录状态

### UI 操作找不到元素

- 确保 kling.ai 页面已完全加载
- 不要手动操作页面（可能导致 DOM 变化）
- 检查页面是否有报错

## 技术细节

### 签名机制

Kling 使用三层签名：
- **sig4 (Jose)**: 生成 `__NS_hxfalcon` URL 参数，通过 VM 混淆的 `kws-6` JS 库实时计算
- **kwpsec**: 生成 `kww` HTTP 头，设备指纹数据
- **Cookie**: `kwssectoken`、`kwscode`、`kwfv1` 等

Chrome 扩展的 content script 通过注入 `<script>` 标签到页面的 MAIN world，使 XHR 请求经过 Kling 自身的 axios 拦截器链，自动完成所有签名。

### 通信协议

Python 和扩展之间使用 JSON 消息格式：

```json
// Python → Extension
{
  "requestId": "uuid",
  "type": "api_call",
  "payload": { "method": "GET", "path": "/api/user/info" }
}

// Extension → Python
{
  "requestId": "uuid",
  "type": "response",
  "success": true,
  "data": { "status": 200, "data": { ... } }
}
```

## License

MIT
