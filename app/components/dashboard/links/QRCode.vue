<script setup lang="ts">
import { Download } from '@lucide/vue'
import QRCodeStyling from 'qr-code-styling'

const props = withDefaults(defineProps<{
  data: string
  image?: string
}>(), {
  image: '',
})

const QR_STYLE_IDS = ['basic', 'rounded', 'dots'] as const

type QrStyleId = typeof QR_STYLE_IDS[number]

const color = ref('#000000')
const style = ref<QrStyleId>('basic')
const showFavicon = ref(false)
const faviconSwitchId = useId()
const qrCodeEl = useTemplateRef<HTMLElement>('qrCodeEl')

let qrCode: QRCodeStyling | undefined
let renderToken = 0

function isQrStyleId(value: unknown): value is QrStyleId {
  return typeof value === 'string' && QR_STYLE_IDS.some(id => id === value)
}

function qrStyle(id: QrStyleId) {
  switch (id) {
    case 'basic':
      return {
        dots: 'square' as const,
        cornersSquare: 'square' as const,
        cornersDot: 'square' as const,
      }
    case 'rounded':
      return {
        dots: 'rounded' as const,
        cornersSquare: 'extra-rounded' as const,
        cornersDot: 'dot' as const,
      }
    case 'dots':
      return {
        dots: 'dots' as const,
        cornersSquare: 'extra-rounded' as const,
        cornersDot: 'dot' as const,
      }
    default: {
      const exhaustive: never = id
      return exhaustive
    }
  }
}

function shapeOptions() {
  const selected = qrStyle(style.value)
  return {
    dotsOptions: { type: selected.dots, color: color.value },
    cornersSquareOptions: { type: selected.cornersSquare, color: color.value },
    cornersDotOptions: { type: selected.cornersDot, color: color.value },
  }
}

function setStyle(value: unknown) {
  if (!isQrStyleId(value) || value === style.value)
    return

  style.value = value
}

function buildOptions(image?: string) {
  return {
    width: 256,
    height: 256,
    data: props.data,
    type: 'svg' as const,
    margin: 10,
    qrOptions: { typeNumber: 0 as const, mode: 'Byte' as const, errorCorrectionLevel: 'Q' as const },
    imageOptions: {
      hideBackgroundDots: true,
      imageSize: 0.4,
      margin: 2,
      // The library otherwise copies the logo through an XHR that never
      // settles on a CORS or network failure, and then draws nothing.
      saveAsBlob: false,
    },
    backgroundOptions: { color: '#ffffff' },
    ...(image && showFavicon.value ? { image } : {}),
    ...shapeOptions(),
  }
}

function paint(instance: QRCodeStyling) {
  const element = qrCodeEl.value
  if (!element)
    return

  qrCode = instance
  element.replaceChildren()
  instance.append(element)
}

function draw(image?: string) {
  const instance = new QRCodeStyling(buildOptions(image))
  return instance.getRawData('svg').then(() => instance)
}

function imageLoads(src: string) {
  return new Promise<boolean>((resolve) => {
    const image = new Image()
    const timer = window.setTimeout(() => {
      image.onload = null
      image.onerror = null
      resolve(false)
    }, 4000)

    image.onload = () => {
      window.clearTimeout(timer)
      resolve(image.naturalWidth > 0 && image.naturalHeight > 0)
    }
    image.onerror = () => {
      window.clearTimeout(timer)
      resolve(false)
    }
    image.src = src
  })
}

function readBlob(blob: Blob) {
  return new Promise<string>((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(String(reader.result))
    reader.onerror = () => reject(reader.error ?? new Error('Could not read image'))
    reader.readAsDataURL(blob)
  })
}

async function resolveQrImage(src: string) {
  try {
    const response = await fetch(src, { signal: AbortSignal.timeout(4000) })
    if (response.ok) {
      const blob = await response.blob()
      if (!blob.type || blob.type.startsWith('image/')) {
        const dataUrl = await readBlob(blob)
        if (dataUrl.startsWith('data:image/') && await imageLoads(dataUrl))
          return dataUrl
      }
    }
  }
  catch {
    // A cross-origin logo can still render when the browser blocks fetch.
  }

  if (await imageLoads(src))
    return src
}

function withTimeout<T>(promise: Promise<T>, ms: number) {
  return new Promise<T>((resolve, reject) => {
    const timer = window.setTimeout(() => reject(new Error('QR draw timed out')), ms)
    promise.then((value) => {
      window.clearTimeout(timer)
      resolve(value)
    }, (error: unknown) => {
      window.clearTimeout(timer)
      reject(error)
    })
  })
}

function recolor(instance: QRCodeStyling, value: string) {
  const selected = qrStyle(style.value)
  instance.update({
    dotsOptions: { type: selected.dots, color: value },
    cornersSquareOptions: { type: selected.cornersSquare, color: value },
    cornersDotOptions: { type: selected.cornersDot, color: value },
  })
}

async function renderQr() {
  const token = ++renderToken
  const base = await draw()
  if (token !== renderToken || !qrCodeEl.value)
    return

  paint(base)

  if (!showFavicon.value)
    return

  const src = props.image
  const image = src ? await resolveQrImage(src) : undefined
  if (!image || token !== renderToken || !qrCodeEl.value)
    return

  const drawnColor = color.value
  try {
    const withLogo = await withTimeout(draw(image), 4000)
    if (color.value !== drawnColor) {
      recolor(withLogo, color.value)
      await withLogo.getRawData('svg')
    }
    if (token !== renderToken || !qrCodeEl.value)
      return

    paint(withLogo)
  }
  catch {
    // A logo that never finishes drawing must not replace the code already on screen.
  }
}

watch(color, (value) => {
  if (qrCode)
    recolor(qrCode, value)
})

watch([style, showFavicon], () => {
  void renderQr()
})

watch(() => [props.data, props.image] as const, () => {
  void renderQr()
})

async function downloadQRCode() {
  const slug = props.data.split('/').pop() || 'code'
  const name = `qr_${slug}`

  try {
    await qrCode?.download({ extension: 'png', name })
  }
  catch {
    const fallback = await draw()
    await fallback.download({ extension: 'png', name })
  }
}

onMounted(() => {
  void renderQr()
})

onBeforeUnmount(() => {
  renderToken += 1
})
</script>

<template>
  <div class="flex w-full flex-col items-center gap-4">
    <div
      ref="qrCodeEl"
      :data-text="data"
      role="img"
      :aria-label="$t('links.qr.text_alternative', { url: data })"
      class="rounded-lg border border-border bg-white p-1 shadow-sm"
    />
    <div class="flex w-full flex-col gap-3">
      <Select :model-value="style" @update:model-value="setStyle">
        <SelectTrigger class="w-full" :aria-label="$t('links.qr.style')">
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          <SelectItem v-for="id in QR_STYLE_IDS" :key="id" :value="id">
            {{ $t(`links.qr.styles.${id}`) }}
          </SelectItem>
        </SelectContent>
      </Select>
      <div class="flex min-h-11 items-center justify-between gap-3">
        <Label :for="faviconSwitchId">
          {{ $t('links.qr.favicon') }}
        </Label>
        <Switch
          :id="faviconSwitchId"
          v-model="showFavicon"
          :disabled="!image"
        />
      </div>
      <div class="flex items-center gap-4">
        <div class="relative flex items-center">
          <label
            class="
              relative size-11 cursor-pointer overflow-hidden rounded-full
              border border-input ring-offset-background
              focus-within:ring-3 focus-within:ring-ring/50
              lg:size-9
            "
            :style="{ backgroundColor: color }"
            :title="$t('links.change_qr_color')"
          >
            <input
              v-model="color"
              type="color"
              class="absolute inset-0 size-full cursor-pointer opacity-0"
              :aria-label="$t('links.change_qr_color')"
              :title="$t('links.change_qr_color')"
            >
          </label>
        </div>
        <Button
          variant="outline"
          size="sm"
          class="
            min-h-11
            lg:min-h-8
          "
          @click="downloadQRCode"
        >
          <Download aria-hidden="true" class="mr-2 size-4" />
          {{ $t('links.download_qr_code') }}
        </Button>
      </div>
    </div>
  </div>
</template>
