// Tiny Moments Scripting 手机客户端入口（PRD v1.5 §11.9）
// - 无配置（站点地址或 Token 缺失）先进入配置页，连接测试成功后进列表。
// - Token 失效（401）时回到配置页重新填写，本地草稿保留。
// - Navigation.present 呈现主界面，关闭后 Script.exit() 释放资源。
//
// 本脚本源码不含任何真实 Token 与站点地址；Token 只存 Keychain。

import { Navigation, NavigationStack, Script, useMemo, useState } from "scripting"
import { ApiClient } from "./api"
import { loadConfig, type AppConfig } from "./store"
import { ConfigView } from "./views/config"
import { HomeView } from "./views/home"

function App() {
  const [config, setConfig] = useState<AppConfig | null>(() => loadConfig())
  // 401 后强制回配置页（保留已存站点地址预填，Token 需重新填写）
  const [needsReconfigure, setNeedsReconfigure] = useState(false)

  const client = useMemo(
    () => (config ? new ApiClient(config.siteUrl, config.token) : null),
    [config],
  )

  if (!config || !client || needsReconfigure) {
    return (
      <NavigationStack>
        <ConfigView
          existing={config}
          onSaved={(saved) => {
            setConfig(saved)
            setNeedsReconfigure(false)
          }}
          onCleared={() => {
            setConfig(null)
            setNeedsReconfigure(false)
          }}
        />
      </NavigationStack>
    )
  }

  return (
    <NavigationStack>
      <HomeView
        client={client}
        config={config}
        onConfigSaved={(saved) => setConfig(saved)}
        onConfigCleared={() => setConfig(null)}
        onUnauthorized={() => setNeedsReconfigure(true)}
      />
    </NavigationStack>
  )
}

async function run() {
  await Navigation.present({ element: <App /> })
  Script.exit()
}

void run()
