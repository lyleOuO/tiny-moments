// 站点与数据（v1.1.0）：改名称/介绍、换封面/头像、统计概览。
// 导出与 Token 管理只在网页后台（导出下载链接会把 Token 暴露在 URL 中，不做）。

import { Button, HStack, List, Section, Text, TextField, VStack, useEffect, useState } from "scripting"
import { errorMessage, type AdminStats, type ApiClient } from "../api"
import { compressSiteAsset, formatBytes, pickImages } from "../images"
import { Thumb } from "./thumb"

export function SiteAdminView({ client, onChanged }: { client: ApiClient; onChanged: () => void }) {
  const [name, setName] = useState("")
  const [description, setDescription] = useState("")
  const [coverUrl, setCoverUrl] = useState<string | null>(null)
  const [avatarUrl, setAvatarUrl] = useState<string | null>(null)
  const [stats, setStats] = useState<AdminStats | null>(null)
  const [loading, setLoading] = useState(true)
  const [busy, setBusy] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)

  async function load() {
    setLoading(true)
    try {
      const [site, adminStats] = await Promise.all([client.site(), client.adminStats()])
      setName(site.name ?? "")
      setDescription(site.description ?? "")
      setCoverUrl(site.coverUrl)
      setAvatarUrl(site.avatarUrl)
      setStats(adminStats)
      setError(null)
    } catch (err) {
      setError(errorMessage(err))
    } finally {
      setLoading(false)
    }
  }

  useEffect(() => {
    void load()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [client])

  async function saveSite() {
    if (busy) return
    if (!name.trim()) {
      await Dialog.alert({ title: "名称不能为空", message: "网站名称需为 1–60 字。" })
      return
    }
    setBusy("site")
    try {
      const saved = await client.updateSite(name.trim(), description.trim())
      setName(saved.name)
      setDescription(saved.description)
      onChanged()
      await Dialog.alert({ title: "已保存", message: "站点名称与介绍已更新。" })
    } catch (err) {
      await Dialog.alert({ title: "保存失败", message: errorMessage(err) })
    } finally {
      setBusy(null)
    }
  }

  async function replaceAsset(kind: "cover" | "avatar") {
    if (busy) return
    const picked = await pickImages(1)
    if (picked.length === 0) return
    setBusy(kind)
    try {
      const compressed = await compressSiteAsset(picked[0], kind)
      const saved = await client.uploadSiteAsset(kind, compressed.data, compressed.width, compressed.height)
      setCoverUrl(saved.coverUrl)
      setAvatarUrl(saved.avatarUrl)
      onChanged()
      await Dialog.alert({ title: "已更新", message: kind === "cover" ? "封面已更换。" : "头像已更换。" })
    } catch (err) {
      await Dialog.alert({ title: "更换失败", message: errorMessage(err) })
    } finally {
      setBusy(null)
    }
  }

  async function removeAsset(kind: "cover" | "avatar") {
    const confirmed = await Dialog.confirm({
      title: kind === "cover" ? "移除封面？" : "移除头像？",
      message: "移除后首页将显示默认样式，可随时重新上传。",
      cancelLabel: "取消",
      confirmLabel: "移除",
    })
    if (!confirmed || busy) return
    setBusy(kind)
    try {
      await client.removeSiteAsset(kind)
      if (kind === "cover") setCoverUrl(null)
      else setAvatarUrl(null)
      onChanged()
    } catch (err) {
      await Dialog.alert({ title: "移除失败", message: errorMessage(err) })
    } finally {
      setBusy(null)
    }
  }

  return (
    <List navigationTitle="站点与数据" refreshable={async () => { await load() }}>
      {error ? (
        <Section header={<Text>出错了</Text>}>
          <Text>{error}</Text>
          <Button title="重试" systemImage="arrow.clockwise" action={() => void load()} />
        </Section>
      ) : null}

      <Section header={<Text>站点</Text>} footer={<Text>名称 1–60 字，介绍不超过 200 字。页脚文案为写死口径，不随名称变化。</Text>}>
        <TextField title="网站名称" value={name} onChanged={setName} prompt="如：元宝" />
        <TextField title="个人介绍" value={description} onChanged={setDescription} prompt="一句话介绍" />
        <Button
          title={busy === "site" ? "保存中…" : "保存名称与介绍"}
          systemImage="checkmark.circle"
          disabled={busy !== null || loading}
          action={() => void saveSite()}
        />
      </Section>

      <Section
        header={<Text>封面与头像</Text>}
        footer={<Text>选图后在本机压缩为 JPEG 上传（封面最长边 1600px、头像方形 512px，建议选方形头像图），EXIF/GPS 不上传。</Text>}
      >
        <HStack spacing={10}>
          <Thumb client={client} url={coverUrl} size={72} />
          <VStack alignment="leading" spacing={4}>
            <Text>{coverUrl ? "当前封面" : "尚未设置封面"}</Text>
            <Button title={busy === "cover" ? "处理中…" : "更换封面"} systemImage="photo" disabled={busy !== null} action={() => void replaceAsset("cover")} />
            {coverUrl ? (
              <Button title="移除封面" systemImage="trash" role="destructive" disabled={busy !== null} action={() => void removeAsset("cover")} />
            ) : null}
          </VStack>
        </HStack>
        <HStack spacing={10}>
          <Thumb client={client} url={avatarUrl} size={56} />
          <VStack alignment="leading" spacing={4}>
            <Text>{avatarUrl ? "当前头像" : "尚未设置头像"}</Text>
            <Button title={busy === "avatar" ? "处理中…" : "更换头像"} systemImage="person.crop.circle" disabled={busy !== null} action={() => void replaceAsset("avatar")} />
            {avatarUrl ? (
              <Button title="移除头像" systemImage="trash" role="destructive" disabled={busy !== null} action={() => void removeAsset("avatar")} />
            ) : null}
          </VStack>
        </HStack>
      </Section>

      <Section
        header={<Text>数据概览</Text>}
        footer={<Text>含仅自己可见动态。完整备份导出与 API Token 管理请到网页后台「数据」区操作（导出链接不带 Token，避免泄露）。</Text>}
      >
        {loading && !stats ? <Text>加载中…</Text> : null}
        {stats ? (
          <VStack alignment="leading" spacing={4}>
            <Text>{`动态 ${stats.postCount} 条（公开 ${stats.publicPostCount} · 私密 ${stats.privatePostCount}）`}</Text>
            <Text>{`图片 ${stats.imageCount} 张 · 总占用 ${formatBytes(stats.totalBytes)}`}</Text>
            <Text>{`高清图 ${formatBytes(stats.displayBytes)} · 缩略图 ${formatBytes(stats.thumbBytes)} · 存量单版本 ${formatBytes(stats.legacyBytes)}`}</Text>
            <Text>{`封面 ${formatBytes(stats.coverBytes)} · 头像 ${formatBytes(stats.avatarBytes)}`}</Text>
            <Text>{`暂存上传 ${stats.pendingUploads} · 待清理 ${stats.cleanupTasks} · 清理失败 ${stats.failedMedia}`}</Text>
          </VStack>
        ) : null}
      </Section>
    </List>
  )
}
