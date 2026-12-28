// 缩略图组件：统一经 fetch 带 Bearer 头下载后显示（私密图片必需，PRD §11.5 / §11.9.3）。
// Scripting 的 Image 组件 imageUrl 不支持自定义请求头，不能用它加载私密图；
// 故这里下载为 UIImage 后用 image 属性渲染，失败显示占位不崩溃。

import { HStack, Image, Text, useEffect, useState } from "scripting"
import type { ApiClient } from "../api"
import { loadThumb } from "../images"

export function Thumb({
  client,
  url,
  size = 56,
}: {
  client: ApiClient
  url: string | null
  size?: number
}) {
  const [image, setImage] = useState<UIImage | null>(null)
  const [failed, setFailed] = useState(false)

  useEffect(() => {
    let alive = true
    setImage(null)
    setFailed(false)
    if (!url) return
    loadThumb(client, url).then((loaded) => {
      if (!alive) return
      if (loaded) setImage(loaded)
      else setFailed(true)
    })
    return () => {
      alive = false
    }
  }, [client, url])

  if (image) {
    return (
      <Image
        image={image}
        resizable
        scaleToFill
        aspectRatio={{ value: 1, contentMode: "fill" }}
        frame={{ width: size, height: size }}
      />
    )
  }
  return (
    <HStack frame={{ width: size, height: size }} alignment="center">
      <Image systemName={failed ? "photo.badge.exclamationmark" : "photo"} />
      {failed ? null : <Text>…</Text>}
    </HStack>
  )
}
