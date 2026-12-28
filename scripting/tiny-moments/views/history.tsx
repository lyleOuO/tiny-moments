// 编辑历史（v1.1.1）：查看上一版快照并恢复（恢复前当前版自动留档，可再撤回）。

import { Button, HStack, Label, List, Section, Text, VStack, useEffect, useState } from "scripting"
import { errorMessage, formatShanghaiDateTime, moodLabel, type ApiClient, type Post, type Revision } from "../api"

export function HistoryView({
  client,
  post,
  onRestored,
}: {
  client: ApiClient
  post: Post
  onRestored: (post: Post) => void
}) {
  const [revisions, setRevisions] = useState<Revision[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [busyId, setBusyId] = useState<string | null>(null)

  async function load() {
    setLoading(true)
    try {
      setRevisions(await client.listHistory(post.id))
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
  }, [client, post.id])

  async function restore(revision: Revision) {
    const confirmed = await Dialog.confirm({
      title: "恢复到这一版？",
      message: "当前内容会先自动留档，恢复后仍可再从历史里撤回。",
      cancelLabel: "取消",
      confirmLabel: "恢复",
    })
    if (!confirmed) return
    setBusyId(revision.id)
    try {
      const restored = await client.restoreRevision(post.id, revision.id)
      onRestored(restored)
      await load()
      await Dialog.alert({ title: "已恢复", message: "动态已恢复到所选历史版本。" })
    } catch (err) {
      await Dialog.alert({ title: "恢复失败", message: errorMessage(err) })
    } finally {
      setBusyId(null)
    }
  }

  return (
    <List navigationTitle="编辑历史" refreshable={async () => { await load() }}>
      {error ? (
        <Section header={<Text>出错了</Text>}>
          <Text>{error}</Text>
          <Button title="重试" systemImage="arrow.clockwise" action={() => void load()} />
        </Section>
      ) : null}
      <Section
        header={<Text>历史版本</Text>}
        footer={<Text>每次编辑自动留存上一版，最多保留 20 版。恢复不会丢失当前版。</Text>}
      >
        {loading ? <Text>加载中…</Text> : null}
        {!loading && !error && revisions.length === 0 ? <Text>还没有历史版本，编辑一次后会出现。</Text> : null}
        {revisions.map((revision) => (
          <VStack key={revision.id} alignment="leading" spacing={8} listRowInsets={{ top: 12, bottom: 12, leading: 16, trailing: 16 }}>
            <Text>{revision.content.trim() ? revision.content.slice(0, 120) : "（图片动态）"}</Text>
            <HStack spacing={6}>
              <Text>{`留档于 ${formatShanghaiDateTime(revision.createdAt)}`}</Text>
              {revision.imageCount > 0 ? <Text>{`${revision.imageCount} 张图`}</Text> : null}
              {revision.pinned ? <Label title="置顶" systemImage="pin.fill" /> : null}
              {revision.visibility === "private" ? <Label title="仅自己可见" systemImage="lock.fill" /> : null}
              {moodLabel(revision.mood) ? <Text>{moodLabel(revision.mood)}</Text> : null}
              {revision.city ? <Text>{`📍 ${revision.city}`}</Text> : null}
            </HStack>
            <Button
              title={busyId === revision.id ? "恢复中…" : "恢复到这一版"}
              systemImage="arrow.uturn.backward"
              disabled={busyId !== null}
              action={() => void restore(revision)}
            />
          </VStack>
        ))}
      </Section>
    </List>
  )
}
