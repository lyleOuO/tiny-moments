// 首次配置 / 设置页（PRD v1.5 §11.9.2）
// - 站点地址自动补 https://、去尾斜杠；Token 密码式遮蔽输入。
// - 「保存并测试连接」依次调 health（通达性）与 site（Token 有效性），
//   成功才保存（Token 存 Keychain、站点地址存 Storage），失败不保存无效配置。
// - 已有配置时可改地址 / 换 Token（Token 留空表示保持不变）/ 清除配置。

import { Button, List, Navigation, Section, SecureField, Text, TextField, useState } from "scripting"
import { ApiClient, ApiError, errorMessage } from "../api"
import { clearConfig, normalizeSiteUrl, saveConfig, type AppConfig } from "../store"

export function ConfigView({
  existing,
  onSaved,
  onCleared,
}: {
  existing: AppConfig | null
  onSaved: (config: AppConfig) => void
  onCleared: () => void
}) {
  const dismiss = Navigation.useDismiss()
  // 新配置默认本站域名；已存旧地址（如 workers.dev）不强制覆盖，可手动改填新域名，Token 不变。
  const [siteInput, setSiteInput] = useState(existing?.siteUrl ?? "https://0u0.pp.ua")
  const [tokenInput, setTokenInput] = useState("")
  const [testing, setTesting] = useState(false)
  const [status, setStatus] = useState<string | null>(null)

  async function testAndSave() {
    if (testing) return
    const siteUrl = normalizeSiteUrl(siteInput)
    if (!siteUrl) {
      await Dialog.alert({
        title: "站点地址不正确",
        message: "请输入完整的站点地址，例如 https://0u0.pp.ua",
      })
      return
    }
    const token = tokenInput.trim() || existing?.token || ""
    if (!token) {
      await Dialog.alert({
        title: "请填写 API Token",
        message: "在网页后台「数据」区生成 API Token（勾选 read / write / delete）后填到这里。",
      })
      return
    }
    setTesting(true)
    setStatus("正在测试连接…")
    const client = new ApiClient(siteUrl, token)
    try {
      try {
        await client.health()
      } catch (error) {
        throw new Error(
          error instanceof ApiError && error.isNetwork
            ? "站点地址无法访问，请检查地址是否正确、网络是否通畅"
            : `站点健康检查失败：${errorMessage(error)}`,
        )
      }
      let siteName: string | null = null
      try {
        const site = await client.site()
        siteName = site.name
      } catch (error) {
        if (error instanceof ApiError && error.isUnauthorized) {
          throw new Error("Token 无效或已吊销，请在网页后台数据区重新生成后填入")
        }
        if (error instanceof ApiError && error.isForbidden) {
          throw new Error("当前 Token 缺少 read 权限，请生成勾选了 read / write / delete 的 Token")
        }
        throw error
      }
      const config: AppConfig = { siteUrl, token }
      saveConfig(config)
      setStatus(siteName ? `已连接「${siteName}」` : "连接成功")
      onSaved(config)
      if (existing) dismiss()
    } catch (error) {
      setStatus(null)
      await Dialog.alert({ title: "连接失败", message: errorMessage(error) })
    } finally {
      setTesting(false)
    }
  }

  async function clear() {
    const confirmed = await Dialog.confirm({
      title: "清除配置？",
      message: "将删除本机保存的站点地址与 API Token（本地草稿保留）。之后需重新填写才能使用。",
      cancelLabel: "取消",
      confirmLabel: "清除",
    })
    if (!confirmed) return
    clearConfig()
    onCleared()
  }

  return (
    <List navigationTitle={existing ? "设置" : "配置 Tiny Moments"}>
      <Section
        header={<Text>站点</Text>}
        footer={<Text>站点地址默认 https://0u0.pp.ua；已保存的旧地址（如 workers.dev）可改填新域名，Token 不变。Token 在网页后台「数据」区生成。</Text>}
      >
        <TextField
          title="站点地址"
          value={siteInput}
          onChanged={setSiteInput}
          prompt="https://0u0.pp.ua"
        />
        <SecureField
          title="API Token"
          value={tokenInput}
          onChanged={setTokenInput}
          prompt={existing ? "已保存，留空保持不变" : "tm_live_…"}
        />
      </Section>
      <Section>
        <Button
          title={testing ? "正在测试连接…" : "保存并测试连接"}
          systemImage="checkmark.circle"
          disabled={testing}
          action={() => void testAndSave()}
        />
        {status ? <Text>{status}</Text> : null}
      </Section>
      {existing ? (
        <Section
          header={<Text>危险区</Text>}
          footer={<Text>怀疑 Token 泄露时，先在网页后台吊销旧 Token，再生成新 Token 填回这里。</Text>}
        >
          <Button title="清除配置" systemImage="trash" role="destructive" action={() => void clear()} />
        </Section>
      ) : null}
    </List>
  )
}
