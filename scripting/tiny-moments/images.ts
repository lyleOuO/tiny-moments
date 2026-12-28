// Tiny Moments Scripting 客户端 —— 选图与图片压缩（PRD v1.5 §10.3 / §10.4 / §11.9.1）
//
// Scripting 无 WebP 编码，客户端压 JPEG 双版本（API 接受 JPEG）：
// - display：最长边 ≤1920px，起始质量 0.82，目标 ≤1.5MB，硬上限 2MB，质量下限 0.60
// - thumb：  最长边 ≤640px， 起始质量 0.75，目标 ≤150KB，硬上限 300KB，质量下限 0.55
// 超目标按约 0.05 步长降档重编码；降至下限仍超目标允许上传，
// 但超硬上限本地即拦截（服务端也会拒绝），提示换图。
// EXIF 处理（2026-12-28 真机反馈修复）：UIImage 是解码后 bitmap，原文件
// GPS/拍摄信息不保留；但方向以 imageOrientation 标志活在对象上，
// toJPEGData 编码时会把方向重新写成新 JPEG 的 EXIF APP1 段（像素不转、
// 靠标签指示方向），服务端因此以 415 拒绝。故顺序必须是：先把方向
// 烘焙进像素（bakeOrientation），编码后再纯 JS 剥离 APP1/APP13 段
// （stripJpegMetadata），上报尺寸以编码产物 SOF 头为准。
// HEIC 由 iOS 原生解码转 JPEG，Live Photo 只取静态图、GIF 只取首帧、
// 透明图 JPEG 白底压平（见 README）。

import type { ApiClient } from "./api"

export const MAX_IMAGES_PER_POST = 12

const DISPLAY_MAX_EDGE = 1920
const DISPLAY_TARGET_BYTES = 1.5 * 1024 * 1024
const DISPLAY_HARD_BYTES = 2 * 1024 * 1024
const DISPLAY_QUALITIES = [0.82, 0.77, 0.72, 0.67, 0.62, 0.6]

const THUMB_MAX_EDGE = 640
const THUMB_TARGET_BYTES = 150 * 1024
const THUMB_HARD_BYTES = 300 * 1024
const THUMB_QUALITIES = [0.75, 0.7, 0.65, 0.6, 0.55]

/** 原始图上限（PRD §10.3）：总像素 ≤50MP、单边 ≤12000px，防大图耗尽内存。 */
const MAX_SOURCE_PIXELS = 50_000_000
const MAX_SOURCE_EDGE = 12000

export type CompressedImage = {
  displayData: Data
  thumbData: Data
  width: number
  height: number
  thumbWidth: number
  thumbHeight: number
  displayBytes: number
  thumbBytes: number
  /** thumb 预览图（队列中展示；不保留原图，控制内存） */
  preview: UIImage
}

export class ImageProcessError extends Error {}

/** 从相册多选图片，limit 为剩余可选数（≤12 总量约束由调用方计算）。 */
export async function pickImages(limit: number): Promise<PHPickerResult[]> {
  if (limit <= 0) return []
  const results = await Photos.pick({ filter: PHPickerFilter.images(), limit })
  return results ?? []
}

/**
 * 把原图缩放为最长边 ≤ maxEdge 的 UIImage（不放大）。
 *
 * renderedIn(size) 的 size 单位为点（pt），输出像素与 image.scale 的换算
 * 待真机验证（PRD §11.9.1 待验证项 1）。这里不假设换算关系：
 * 先按 scale 估算点尺寸渲染，再以渲染结果的实际像素（width/height）
 * 校验并按比例修正重渲染，最多 3 次，使输出像素最长边逼近目标且不超限。
 */
function renderScaled(source: UIImage, maxEdge: number): UIImage {
  const srcW = source.width
  const srcH = source.height
  const longEdge = Math.max(srcW, srcH)
  if (longEdge <= maxEdge) {
    // 不放大；仍重绘一次以校正方向、剥离元数据并统一为正向 bitmap。
    // 若重绘失败则退回原图编码（方向风险见 README 待真机验证项）。
    const scale = Math.max(1, source.scale || 1)
    return source.renderedIn({ width: srcW / scale, height: srcH / scale }) ?? source
  }
  const ratio = maxEdge / longEdge
  const targetW = Math.max(1, Math.round(srcW * ratio))
  const targetH = Math.max(1, Math.round(srcH * ratio))
  const scale = Math.max(1, source.scale || 1)
  let pointW = targetW / scale
  let pointH = targetH / scale
  let rendered: UIImage | null = null
  for (let attempt = 0; attempt < 3; attempt++) {
    rendered = source.renderedIn({ width: pointW, height: pointH })
    if (!rendered) break
    const actualLong = Math.max(rendered.width, rendered.height)
    if (actualLong <= maxEdge && actualLong >= maxEdge * 0.9) break
    // 按实际输出与目标的比例修正点尺寸后重渲染
    const fix = maxEdge / actualLong
    pointW *= fix
    pointH *= fix
  }
  if (!rendered) throw new ImageProcessError("图片缩放失败，请换一张图片重试")
  if (Math.max(rendered.width, rendered.height) > maxEdge) {
    throw new ImageProcessError("图片缩放后仍超过尺寸上限，请换一张图片重试")
  }
  return rendered
}


/**
 * 把 EXIF 方向烘焙进像素，返回 imageOrientation 为 up 的图。
 * 首选 toPixels/fromPixels（文档明确「normalizes image orientation」，
 * 特性检测后使用）；否则按 imageOrientation 用 rotated() 校正
 * （right=顺时针 90°、down=180°、left=270°，镜像类先翻转标志再旋转，
 * 组合语义待真机逐值验证，见 README）。已是 up 时原样返回，避免二次旋转
 * （renderedIn 若已烘焙，输出即为 up）。
 */
function bakeOrientation(image: UIImage): UIImage {
  const orientation = (image as { imageOrientation?: string }).imageOrientation
  if (!orientation || orientation === "up" || orientation === "unknown") return image
  const anyImage = image as unknown as {
    toPixels?: () => unknown
    rotated?: (degrees: number) => UIImage | null
    withHorizontallyFlippedOrientation?: () => UIImage | null
  }
  const fromPixels = (
    UIImage as unknown as { fromPixels?: (pixels: unknown) => UIImage | null }
  ).fromPixels
  if (typeof anyImage.toPixels === "function" && typeof fromPixels === "function") {
    try {
      const rebuilt = fromPixels(anyImage.toPixels())
      if (rebuilt) return rebuilt
    } catch {
      // fall through to rotation
    }
  }
  if (typeof anyImage.rotated !== "function") return image
  let working: UIImage = image
  let degrees = 0
  switch (orientation) {
    case "right":
      degrees = 90
      break
    case "down":
      degrees = 180
      break
    case "left":
      degrees = 270
      break
    case "upMirrored":
      degrees = 0
      break
    case "rightMirrored":
      degrees = 90
      break
    case "downMirrored":
      degrees = 180
      break
    case "leftMirrored":
      degrees = 270
      break
    default:
      return image
  }
  if (orientation.endsWith("Mirrored") && anyImage.withHorizontallyFlippedOrientation) {
    working = anyImage.withHorizontallyFlippedOrientation() ?? working
  }
  if (degrees === 0) return working
  const rotated = (working as typeof anyImage).rotated?.(degrees)
  return rotated ?? working
}

/**
 * 纯 JS 剥离 JPEG 的 APP1（EXIF/XMP）与 APP13（Photoshop IRB）段，
 * 保留 JFIF APP0 与全部编码段，SOS 后扫描数据原样拷贝。
 * 与服务端 stripJpegMetadataSegments 同一算法。剥离失败抛错，
 * 宁可本地拦截也不上传带 EXIF 的文件。
 */
export function stripJpegMetadataBytes(b: Uint8Array): Uint8Array {
  if (b.length < 4 || b[0] !== 0xff || b[1] !== 0xd8) return b
  const out: number[] = [0xff, 0xd8]
  let offset = 2
  while (offset + 4 <= b.length) {
    if (b[offset] !== 0xff) return b
    let marker = b[offset + 1]
    let markerStart = offset
    while (marker === 0xff && offset + 2 < b.length) {
      offset++
      marker = b[offset + 1]
      markerStart = offset
    }
    if (marker === 0xda) {
      for (let i = markerStart; i < b.length; i++) out.push(b[i])
      return new Uint8Array(out)
    }
    if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd9)) {
      out.push(0xff, marker)
      offset += 2
      if (marker === 0xd9) return new Uint8Array(out)
      continue
    }
    const segmentLength = (b[offset + 2] << 8) | b[offset + 3]
    if (segmentLength < 2 || offset + 2 + segmentLength > b.length) return b
    if (marker !== 0xe1 && marker !== 0xed) {
      for (let i = markerStart; i < offset + 2 + segmentLength; i++) out.push(b[i])
    }
    offset += 2 + segmentLength
  }
  return new Uint8Array(out)
}

function stripJpegMetadata(data: Data): Data {
  const bytes = data.toUint8Array()
  if (!bytes) throw new ImageProcessError("图片编码数据读取失败，请换一张图片重试")
  const cleaned = stripJpegMetadataBytes(bytes)
  if (cleaned.length === bytes.length) return data
  const out = Data.fromUint8Array(cleaned)
  if (!out) throw new ImageProcessError("图片 EXIF 清理失败，请换一张图片重试")
  return out
}

/** 从 JPEG SOF 头解析实际像素尺寸（上报尺寸以编码产物为准）。 */
export function jpegDimensions(b: Uint8Array): { width: number; height: number } | null {
  let offset = 2
  while (offset + 9 <= b.length) {
    if (b[offset] !== 0xff) return null
    const marker = b[offset + 1]
    if (marker === 0xda) return null
    if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd9)) {
      offset += 2
      continue
    }
    const segmentLength = (b[offset + 2] << 8) | b[offset + 3]
    if (segmentLength < 2) return null
    const isSof =
      marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc
    if (isSof) {
      const height = (b[offset + 5] << 8) | b[offset + 6]
      const width = (b[offset + 7] << 8) | b[offset + 8]
      return width > 0 && height > 0 ? { width, height } : null
    }
    offset += 2 + segmentLength
  }
  return null
}

/** 按质量档位编码 JPEG：达到目标体积即停；超硬上限抛错拦截。 */
function encodeJpeg(
  image: UIImage,
  qualities: number[],
  targetBytes: number,
  hardBytes: number,
  label: string,
): Data {
  const baked = bakeOrientation(image)
  let last: Data | null = null
  for (const quality of qualities) {
    const raw = baked.toJPEGData(quality)
    if (!raw) continue
    const data = stripJpegMetadata(raw)
    last = data
    if (data.size <= targetBytes) return data
  }
  if (!last) throw new ImageProcessError(`${label}编码失败，请换一张图片重试`)
  if (last.size > hardBytes) {
    throw new ImageProcessError(
      `${label}压缩后仍超过大小上限（${formatBytes(last.size)}），请换一张图片`,
    )
  }
  // 降至质量下限仍超目标但未超硬上限：优先清晰度，允许上传（PRD §10.3）
  return last
}

export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(0)} KB`
  return `${(bytes / 1024 / 1024).toFixed(2)} MB`
}

/**
 * 解码一张选图结果并压缩为 display + thumb 双版本 JPEG。
 * 逐张串行调用（调用方保证），处理完即释放原图引用，控制 12 张连续处理内存。
 */
export async function compressPickedImage(result: PHPickerResult): Promise<CompressedImage> {
  let source = await result.uiImage()
  if (!source) {
    // 降级：经沙盒文件路径再解码一次（HEIC 等格式的另一条路径，见 PRD §11.9.1）
    const path = await result.imagePath().catch(() => null)
    if (path) source = UIImage.fromFile(path)
  }
  if (!source) {
    throw new ImageProcessError("这张图片无法解码（可能是 HEIC 或损坏文件），请在相册中转换后重试或换一张")
  }
  const { width: srcW, height: srcH } = source
  if (srcW <= 0 || srcH <= 0) throw new ImageProcessError("这张图片尺寸异常，请换一张")
  if (Math.max(srcW, srcH) > MAX_SOURCE_EDGE || srcW * srcH > MAX_SOURCE_PIXELS) {
    throw new ImageProcessError("这张图片像素过大（上限 50MP / 单边 12000px），请缩小后重试")
  }

  const display = renderScaled(source, DISPLAY_MAX_EDGE)
  const displayData = encodeJpeg(
    display,
    DISPLAY_QUALITIES,
    DISPLAY_TARGET_BYTES,
    DISPLAY_HARD_BYTES,
    "高清图",
  )
  const thumb = renderScaled(source, THUMB_MAX_EDGE)
  const thumbData = encodeJpeg(thumb, THUMB_QUALITIES, THUMB_TARGET_BYTES, THUMB_HARD_BYTES, "缩略图")

  const displayDims =
    jpegDimensions(displayData.toUint8Array() ?? new Uint8Array()) ?? {
      width: display.width,
      height: display.height,
    }
  const thumbDims =
    jpegDimensions(thumbData.toUint8Array() ?? new Uint8Array()) ?? {
      width: thumb.width,
      height: thumb.height,
    }
  return {
    displayData,
    thumbData,
    width: displayDims.width,
    height: displayDims.height,
    thumbWidth: thumbDims.width,
    thumbHeight: thumbDims.height,
    displayBytes: displayData.size,
    thumbBytes: thumbData.size,
    preview: thumb,
  }
}

// —— 缩略图内存缓存：列表滚动不重复请求；私密图经 ApiClient 带 Token 取图 ——

const thumbCache = new Map<string, UIImage>()
const thumbInflight = new Map<string, Promise<UIImage | null>>()
const THUMB_CACHE_LIMIT = 120

export function loadThumb(client: ApiClient, url: string): Promise<UIImage | null> {
  const key = client.resolveUrl(url)
  const cached = thumbCache.get(key)
  if (cached) return Promise.resolve(cached)
  const inflight = thumbInflight.get(key)
  if (inflight) return inflight
  const promise = client
    .fetchImage(url)
    .then((image) => {
      if (image) {
        if (thumbCache.size >= THUMB_CACHE_LIMIT) {
          const oldest = thumbCache.keys().next().value
          if (oldest) thumbCache.delete(oldest)
        }
        thumbCache.set(key, image)
      }
      return image
    })
    .finally(() => {
      thumbInflight.delete(key)
    })
  thumbInflight.set(key, promise)
  return promise
}

/** 封面/头像单图 JPEG 压缩（服务端上限：封面 1600px/300KB，头像方形 512px/30KB）。 */
export async function compressSiteAsset(
  result: PHPickerResult,
  kind: "cover" | "avatar",
): Promise<{ data: Data; width: number; height: number; preview: UIImage }> {
  let source = await result.uiImage()
  if (!source) {
    const path = await result.imagePath().catch(() => null)
    if (path) source = UIImage.fromFile(path)
  }
  if (!source) throw new ImageProcessError("这张图片无法解码，请换一张")
  if (Math.max(source.width, source.height) > MAX_SOURCE_EDGE || source.width * source.height > MAX_SOURCE_PIXELS) {
    throw new ImageProcessError("这张图片像素过大，请缩小后重试")
  }
  const maxEdge = kind === "cover" ? 1600 : 512
  const hardBytes = kind === "cover" ? 300 * 1024 : 30 * 1024
  let rendered = renderScaled(source, maxEdge)
  if (kind === "avatar" && rendered.width !== rendered.height) {
    // 服务端要求方形：按短边渲染为正方形（可能拉伸，建议选方形图，真机待验）。
    const side = Math.min(rendered.width, rendered.height)
    const scale = Math.max(1, rendered.scale || 1)
    rendered = rendered.renderedIn({ width: side / scale, height: side / scale }) ?? rendered
  }
  const data = encodeJpeg(rendered, [0.82, 0.75, 0.68, 0.6, 0.52, 0.45], hardBytes, hardBytes, kind === "cover" ? "封面图" : "头像")
  const dims = jpegDimensions(data.toUint8Array() ?? new Uint8Array()) ?? { width: rendered.width, height: rendered.height }
  return { data, width: dims.width, height: dims.height, preview: rendered }
}
