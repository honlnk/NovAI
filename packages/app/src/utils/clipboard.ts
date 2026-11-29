/**
 * 写入剪贴板（移动端 UI 适配计划 §2.5，做法同 DeepSeek Harness 的 writeClipboard）。
 *
 * 浏览器只在 https（或本机地址）下提供异步剪贴板接口，手机经 http 地址访问时接口缺失；
 * 接口在、但权限被拒时写入也会抛错。两种情况都退到旧的复制命令——它依赖触发这次复制的
 * 用户手势仍然有效，所以调用方必须在点击处理里直接 await，不要先等别的异步操作。
 *
 * 只回答「写没写进去」，成功提示由各按钮自己给。
 *
 * @param text 要放进剪贴板的原文
 * @returns 仅当宿主接受了这次写入时为 true
 */
export async function writeClipboard(text: string): Promise<boolean> {
  // 类型声明里 clipboard 不是可选项，但非安全上下文下运行时就是没有
  if (typeof navigator !== 'undefined' && typeof navigator.clipboard?.writeText === 'function') {
    try {
      await navigator.clipboard.writeText(text)
      return true
    } catch {
      // 权限被拒时异步接口写不进去，旧命令仍可能成功，继续往下
    }
  }
  return copyWithExecCommand(text)
}

/** 退路：往页面里放一个只读的隐藏文本域，选中后执行旧的复制命令，做完把焦点还回去。 */
function copyWithExecCommand(text: string): boolean {
  if (typeof document === 'undefined' || typeof document.execCommand !== 'function') {
    return false
  }
  const exec = document.execCommand.bind(document)
  // 选中文本域会把焦点挪走；记下来还回去，键盘用户仍停在复制按钮上
  const focused = document.activeElement
  const el = document.createElement('textarea')
  el.value = text
  el.setAttribute('readonly', '')
  el.style.position = 'fixed'
  el.style.left = '-9999px'
  try {
    document.body.appendChild(el)
    el.select()
    return exec('copy')
  } catch {
    return false
  } finally {
    el.remove()
    if (focused instanceof HTMLElement) focused.focus({ preventScroll: true })
  }
}
