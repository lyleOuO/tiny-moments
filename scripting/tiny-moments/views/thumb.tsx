// 缩略图组件：统一经 fetch 带 Bearer 头下载后显示（私密图片必需，PRD §11.5 / §11.9.3）。
// 固定 size×size 点、scaleToFill + clipShape 圆角裁切（官方 Image/clipShape 文档）；
// 不用 aspectRatio（真机实测与 scaleToFill 叠加会溢出盖住文字）。
// 无 URL 返回 null 不占位；加载中/失败只显示固定尺寸小图标，无「…」文字。

import { HStack, Image, useEffect, useState } from "scripting"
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

  if (!url) return null
  if (image) {
    return (
      <Image
        image={image}
        resizable
        scaleToFill
        frame={{ width: size, height: size }}
        clipShape={{ type: "rect", cornerRadius: 8 }}
      />
    )
  }
  return (
    <HStack frame={{ width: size, height: size }} alignment="center">
      <Image systemName={failed ? "photo.badge.exclamationmark" : "photo"} imageScale="small" />
    </HStack>
  )
}
