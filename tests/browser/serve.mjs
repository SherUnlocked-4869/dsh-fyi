import { build } from 'esbuild'
import { createServer } from 'node:http'
import { fileURLToPath } from 'node:url'

const result = await build({
  entryPoints: [fileURLToPath(new URL('client.tsx', import.meta.url))], bundle: true,
  platform: 'browser', format: 'iife', jsx: 'automatic', write: false,
  define: { 'process.env.NODE_ENV': '"production"' },
})
const html = `<!doctype html><html lang="zh-CN"><meta charset="UTF-8"><title>客户端回归测试</title>
<style>html{color-scheme:light;background:#fff;color:#1c1e21}html[data-theme=dark]{color-scheme:dark;background:#29292c;color:#f9fafb}body{font:14px system-ui;margin:24px}button,select{padding:6px}#dock{position:relative;margin-top:420px}#results{white-space:pre-wrap}#settings{max-width:640px}#preview-controls{display:flex;gap:12px;align-items:center;flex-wrap:wrap;margin:16px 0}#composer{margin:16px 0;max-width:640px}[data-composer-card]{position:relative;display:flex;flex-direction:column;gap:12px;padding-top:8px;border:1px solid #d0d5dd;border-radius:14px;background:#fff}[data-composer-input]{box-sizing:border-box;min-height:36px;padding:4px 8px 0 14px;font:inherit;line-height:24px;white-space:pre-wrap;outline:none}[data-composer-placeholder]{position:absolute;left:14px;top:12px;color:#8a8f98;pointer-events:none}</style>
<h1>FYI 客户端回归</h1><p>真实 React 组件与确定性模拟接口；不连接 Harness 会话或模型。</p>
<button id="run">运行回归</button><pre id="results" role="status"></pre>
<div id="preview-controls"><button id="preview">显示设置演示</button>
<label>演示主题 <select id="theme"><option value="light">浅色</option><option value="dark">深色</option></select></label>
<label>演示宽度 <select id="width"><option value="640px">标准</option><option value="320px">窄屏</option></select></label></div>
<div id="composer"><div data-composer-card><div data-composer-overlay id="overlay"></div><div contenteditable="true" data-composer-input role="textbox" aria-label="输入"></div><div data-composer-placeholder>输入消息</div></div></div>
<div id="settings"></div><div id="dock"></div>
<script>${result.outputFiles[0].text.replace(/<\/script/giu, '<\\/script')}</script></html>`
const port = Number(process.env.YSK_TEST_PORT ?? 3100)
const server = createServer((_, response) => {
  response.setHeader('content-type', 'text/html; charset=utf-8')
  response.end(html)
})
server.listen(port, '127.0.0.1', () => console.log(`客户端回归：http://127.0.0.1:${port}`))
process.on('SIGINT', () => server.close())
process.on('SIGTERM', () => server.close())
