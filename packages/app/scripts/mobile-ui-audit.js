/**
 * 移动端界面体检脚本（移动端 UI 适配计划 §4.3）。
 *
 * 在页面里执行：不参与构建，不被应用引用。用法：
 *   1. 把浏览器视口调到目标尺寸（例如 360×800），进入要检查的页面与状态。
 *   2. 把本文件的全部内容粘贴进浏览器控制台后回车；自动化工具也可以把整份源码当成一个表达式求值。
 *      要量触点，先打开浏览器的触摸模拟——外扩命中区的伪元素和 pointer: coarse 样式只在触屏下存在，
 *      鼠标环境里量到的是控件自身的尺寸。
 *   3. 脚本打印一份摘要，并返回完整结果对象。换参数再跑：
 *        window.__novaiMobileAudit({ touch: false })              只查溢出
 *        window.__novaiMobileAudit({ standard: 44, compact: 24 })  自定两档尺寸
 *
 * 三项检查：
 *   - 横向溢出：逐个文本节点与元素量矩形，超出视口左右边界的记为溢出；被祖先滚动容器或裁切容器收住的
 *     记为「容器内」（例如表格的横向滚动容器），不计入溢出。整棵子树都在屏幕外的（收起的抽屉）不查。
 *   - 代码块横向滚动条：Markdown 正文里出现横向滚动的代码块。
 *   - 触点：枚举可见的可点元素，按「元素矩形加伪元素外扩矩形」算命中区。
 *       44 档：全部可点元素。
 *       24 档：带 data-touch-tier="compact" 属性的容器里的目标（底部状态栏、消息流里的过程行），
 *              另查相邻目标间距不小于 8px。
 *       豁免：消息正文里的行内链接、表格内的元素、代码块的复制按钮、图形画布里的元素，
 *              以及带 data-audit-exempt 属性的元素及其子孙。
 *     输出不达标清单与命中区相互重叠的相邻目标：上下级嵌套的不算相邻；收起的抽屉里与屏幕两侧之外的不量；
 *     被开着的抽屉或弹窗盖住的不算重叠（结果对象里单列，记下最上层是谁）；开着的菜单、下拉列表、对话框
     压在底下的目标上也不算重叠；
 *     命中区有交集还要在其中取样做命中测试——一方确实接到点击、并且压到的是另一方可见盒子的一部分，才记为重叠。
 *     输入框内嵌的按钮（密码框的显隐、搜索框的清除一类）不算：它贴在输入框里侧，整个落在输入框为它预留的内边距里，
 *     没盖住可输入的文字区（结果对象里单列）。列表行行尾叠放的动作按钮（会话列表的「更多操作」）同理：
     整个落在同一个列表项的那一行里，没盖到行里的文字。
     「可见盒子」指被滚动容器、裁切容器收住之后还看得见的那部分——
 *     弹窗底栏压着滚出去半截的输入框，不算底栏压到了输入框。
 *
 * 结果对象的 ok：溢出为 0、带滚动条的代码块为 0，且（开启触点检查时）不达标、重叠、间距不足都为 0。
 * ok 按窄屏门禁判定：宽屏下代码块本来就在容器内横向滚动，做桌面回归时只看溢出、页面级溢出与字号三项。
 */

(() => {
  'use strict'

  const DEFAULTS = {
    touch: true,
    standard: 44,
    compact: 24,
    compactGap: 8,
    tolerance: 0.5,
  }

  /** 原生控件、带交互角色的元素、带点击处理的元素 */
  const CONTROLS = [
    'a[href]',
    'button',
    'input',
    'select',
    'textarea',
    'summary',
    '[role="button"]',
    '[role="tab"]',
    '[role="link"]',
    '[role="menuitem"]',
    '[role="option"]',
    '[role="checkbox"]',
    '[role="radio"]',
    '[role="switch"]',
    '[onclick]',
  ].join(',')

  /** 列表行一类：没有语义角色，靠样式类表明可点（点击处理由框架挂上，页面里看不到属性） */
  const POINTER = '.cursor-pointer'

  /** 只靠 tabindex 可聚焦的不算可点：要同时带角色、点击处理或可点样式类才算 */
  const FOCUSABLE = '[tabindex]:not([tabindex="-1"])'

  /** 24 档容器：只有这些容器里的目标才按 24 档量 */
  const COMPACT_ROOT = '[data-touch-tier="compact"]'

  /** 豁免：不量触点 */
  const EXEMPT = [
    '.markdown-body a',
    'table',
    '.md-code-block button',
    'svg',
    'canvas',
    '[data-audit-exempt]',
  ].join(',')

  const round = (value) => Math.round(value * 10) / 10

  function toBox(rect) {
    const left = round(rect.left)
    const top = round(rect.top)
    const right = round(rect.right)
    const bottom = round(rect.bottom)
    return {
      x: left,
      y: top,
      w: round(right - left),
      h: round(bottom - top),
      left,
      right,
      top,
      bottom,
    }
  }

  /** 把两个矩形并起来 */
  function union(a, b) {
    if (!b) return a
    if (!a) return b
    const left = Math.min(a.left, b.left)
    const top = Math.min(a.top, b.top)
    const right = Math.max(a.right, b.right)
    const bottom = Math.max(a.bottom, b.bottom)
    return { left, top, right, bottom, x: left, y: top, w: right - left, h: bottom - top }
  }

  /** 计算值里的像素数；auto、百分比等返回 null */
  function pixels(value) {
    const match = /^(-?\d+(?:\.\d+)?)px$/.exec(value)
    return match ? Number(match[1]) : null
  }

  /**
   * 伪元素的矩形。只认「宿主相对定位、伪元素绝对定位」的外扩写法：
   * 偏移按宿主矩形换算，宽高取布局后的实际值。其它定位方式的伪元素不算命中区。
   */
  function pseudoRect(element, host, pseudo) {
    const style = getComputedStyle(element, pseudo)
    if (style.content === 'none' || style.content === 'normal') return null
    if (style.position !== 'absolute' && style.position !== 'fixed') return null
    if (style.display === 'none' || style.visibility === 'hidden' || style.opacity === '0') return null
    const width = pixels(style.width)
    const height = pixels(style.height)
    if (width === null || height === null || (width <= 0 && height <= 0)) return null
    const top = pixels(style.top)
    const right = pixels(style.right)
    const bottom = pixels(style.bottom)
    const left = pixels(style.left)
    let x
    if (left !== null) x = host.left + left
    else if (right !== null) x = host.right - right - width
    else x = host.left
    let y
    if (top !== null) y = host.top + top
    else if (bottom !== null) y = host.bottom - bottom - height
    else y = host.top
    return { left: x, top: y, right: x + width, bottom: y + height }
  }

  /**
   * 勾选框、单选框的文字标签：点标签等于点控件本身，标签的矩形算进命中区。
   * 认两种写法：控件包在 label 里，或者 label 的 for 指向控件的 id
   */
  function associatedLabel(element) {
    if (element.tagName !== 'INPUT') return null
    const type = (element.getAttribute('type') || 'text').toLowerCase()
    if (type !== 'checkbox' && type !== 'radio') return null
    const wrapping = element.closest('label')
    if (wrapping) return wrapping
    const id = element.id
    return id ? document.querySelector(`label[for="${id.replace(/"/g, '\\"')}"]`) : null
  }

  /** 命中区：元素矩形加上两个伪元素的外扩矩形，勾选框、单选框再加上文字标签 */
  function hitRect(element) {
    const host = element.getBoundingClientRect()
    let hit = {
      left: host.left,
      top: host.top,
      right: host.right,
      bottom: host.bottom,
    }
    for (const pseudo of ['::before', '::after']) {
      hit = union(hit, pseudoRect(element, host, pseudo))
    }
    const label = associatedLabel(element)
    if (label) hit = union(hit, label.getBoundingClientRect())
    return toBox(hit)
  }

  function describe(element) {
    const label =
      element.getAttribute('aria-label') ||
      element.getAttribute('title') ||
      element.getAttribute('placeholder') ||
      ''
    const own = Array.from(element.childNodes)
      .filter((node) => node.nodeType === Node.TEXT_NODE)
      .map((node) => node.nodeValue.trim())
      .join(' ')
    const path = []
    for (let node = element; node && node.nodeType === Node.ELEMENT_NODE && path.length < 4; node = node.parentElement) {
      const id = node.id ? `#${node.id}` : ''
      const classes = typeof node.className === 'string' ? node.className.trim().split(/\s+/).slice(0, 4).join('.') : ''
      path.unshift(node.tagName.toLowerCase() + id + (classes ? `.${classes}` : ''))
    }
    return {
      tag: element.tagName.toLowerCase(),
      id: element.id || undefined,
      cls: (typeof element.className === 'string' ? element.className : '').trim().slice(0, 120) || undefined,
      text: (label || own).replace(/\s+/g, ' ').slice(0, 40) || undefined,
      path: path.join(' > '),
    }
  }

  /** 元素被祖先的滚动容器、裁切容器收住之后，还看得见的那部分 */
  function visibleRect(element) {
    let rect = element.getBoundingClientRect()
    for (let node = element.parentElement; node && node.nodeType === Node.ELEMENT_NODE; node = node.parentElement) {
      const style = getComputedStyle(node)
      if (style.overflowX === 'visible' && style.overflowY === 'visible') continue
      const clip = node.getBoundingClientRect()
      const left = Math.max(rect.left, clip.left)
      const top = Math.max(rect.top, clip.top)
      const right = Math.min(rect.right, clip.right)
      const bottom = Math.min(rect.bottom, clip.bottom)
      rect = new DOMRect(left, top, Math.max(0, right - left), Math.max(0, bottom - top))
    }
    return rect
  }

  function isVisible(element, rect) {
    if (rect.width <= 0 || rect.height <= 0) return false
    for (let node = element; node && node.nodeType === Node.ELEMENT_NODE; node = node.parentElement) {
      const style = getComputedStyle(node)
      if (style.display === 'none' || style.visibility === 'hidden') return false
    }
    return true
  }

  /** 某个点上实际会接到点击的可点元素：命中测试最上层的元素（伪元素算宿主的）往上找最近的可点元素 */
  function receiverAt(x, y, candidates) {
    const stack = document.elementsFromPoint(x, y)
    for (let node = stack[0]; node && node.nodeType === Node.ELEMENT_NODE; node = node.parentElement) {
      if (candidates.has(node)) return node
    }
    return null
  }

  /** 浮层根节点：开着的菜单、下拉列表、对话框（它们盖住底下的目标不算重叠） */
  const POPOVER = '[role="menu"], [role="listbox"], [role="dialog"], [aria-modal="true"]'

  function inside(x, y, box) {
    return x >= box.left && x <= box.right && y >= box.top && y <= box.bottom
  }

  /**
   * 元素的内容区（去掉边框和内边距）
   */
  function contentBox(target) {
    const box = target.box
    const style = getComputedStyle(target.element)
    return {
      left: box.left + parseFloat(style.borderLeftWidth) + parseFloat(style.paddingLeft),
      right: box.right - parseFloat(style.borderRightWidth) - parseFloat(style.paddingRight),
      top: box.top + parseFloat(style.borderTopWidth) + parseFloat(style.paddingTop),
      bottom: box.bottom - parseFloat(style.borderBottomWidth) - parseFloat(style.paddingBottom),
    }
  }

  /** 内框整个落在外框的内容区之外（左右让开，或者上下让开） */
  function clearsContent(inner, content) {
    return (
      inner.right <= content.left + 0.5 ||
      inner.left >= content.right - 0.5 ||
      inner.bottom <= content.top + 0.5 ||
      inner.top >= content.bottom - 0.5
    )
  }

  /** 按钮自己绝对定位，或者被包在一个绝对定位的壳里（会话列表的「更多操作」连着它的下拉菜单一起定位） */
  function isAbsolutelyPositionedButton(target) {
    if (!target.element.matches('button, [role="button"]')) return false
    for (let node = target.element; node && node !== document.body; node = node.parentElement) {
      const position = getComputedStyle(node).position
      if (position === 'absolute' || position === 'fixed') return true
      if (node.matches('li, [role="option"], [role="menuitem"], tr')) return false
    }
    return false
  }

  /**
   * 叠在「宿主」里的动作按钮——两者命中区有交集是有意为之，不算互相压到。两种：
   * - 输入框内嵌的按钮（密码框的显隐按钮）：按钮绝对定位、整个落在输入框里侧，并且不压到输入框的文字区；
   * - 列表行行尾的动作按钮（会话列表的「更多操作」）：按钮绝对定位（或包在绝对定位的壳里）、
   *   整个落在同一个列表项的那一行里，并且不压到行的文字区。
   * 文字区 = 去掉边框和内边距之后的内容区。返回 { holder, action }，不是这两种关系返回 null。
   */
  function embeddedAction(a, b) {
    const field = a.element.matches('input, textarea') ? a : b.element.matches('input, textarea') ? b : null
    if (field) {
      const adornment = field === a ? b : a
      if (!isAbsolutelyPositionedButton(adornment)) return null
      const box = field.box
      const inner = adornment.box
      if (inner.left < box.left || inner.right > box.right) return null
      if (clearsContent(inner, contentBox(field))) return { holder: field, action: adornment }
      return null
    }
    const action = isAbsolutelyPositionedButton(a) ? a : isAbsolutelyPositionedButton(b) ? b : null
    const row = action ? (action === a ? b : a) : null
    if (!row || isAbsolutelyPositionedButton(row)) return null
    const item = 'li, [role="option"], [role="menuitem"], tr'
    const rowItem = row.element.closest(item)
    if (!rowItem || rowItem !== action.element.closest(item)) return null
    const inner = action.box
    const box = row.visible
    if (inner.left < box.left - 0.5 || inner.right > box.right + 0.5 || inner.top < box.top - 0.5 || inner.bottom > box.bottom + 0.5) {
      return null
    }
    return clearsContent(inner, contentBox(row)) ? { holder: row, action } : null
  }

  /** 交集区域里的取样点：中心一个，够大时四角内侧各一个 */
  function samplePoints(left, right, top, bottom) {
    const points = [[(left + right) / 2, (top + bottom) / 2]]
    if (right - left > 8 && bottom - top > 8) {
      for (const fx of [0.25, 0.75]) {
        for (const fy of [0.25, 0.75]) {
          points.push([left + (right - left) * fx, top + (bottom - top) * fy])
        }
      }
    }
    return points
  }

  /** 自己在视口内、且把超宽内容收住的祖先（横向滚动或裁切）；没有返回 null */
  function horizontalContainer(element, viewportWidth, tolerance) {
    for (let node = element; node && node !== document.documentElement; node = node.parentElement) {
      const style = getComputedStyle(node)
      const overflowX = style.overflowX
      const clips = overflowX === 'auto' || overflowX === 'scroll' || overflowX === 'overlay' || overflowX === 'hidden' || overflowX === 'clip'
      if (!clips) continue
      const rect = node.getBoundingClientRect()
      if (rect.right > viewportWidth + tolerance || rect.left < -tolerance) continue
      if (overflowX === 'hidden' || overflowX === 'clip' || node.scrollWidth > node.clientWidth + 1) return node
    }
    return null
  }

  /** 整棵子树都在屏幕外（收起的抽屉等）：不查 */
  function inOffscreenSubtree(element, viewportWidth) {
    for (let node = element; node && node !== document.body; node = node.parentElement) {
      const rect = node.getBoundingClientRect()
      if (rect.width > 0 && (rect.right <= 0 || rect.left >= viewportWidth)) return true
    }
    return false
  }

  function checkOverflow(viewportWidth, tolerance) {
    const overflow = []
    const contained = new Map()
    const seen = new Map()

    const judge = (element, rect) => {
      if (rect.right <= viewportWidth + tolerance && rect.left >= -tolerance) return
      if (inOffscreenSubtree(element, viewportWidth)) return
      const container = horizontalContainer(element, viewportWidth, tolerance)
      if (container) {
        const key = (typeof container.className === 'string' ? container.className : container.tagName)
          .trim()
          .split(/\s+/)
          .slice(0, 3)
          .join('.')
        contained.set(key, (contained.get(key) ?? 0) + 1)
        return
      }
      // 同一横向范围的嵌套外壳只报最里面那个
      const key = `${Math.round(rect.left)}|${Math.round(rect.right)}`
      seen.set(key, {
        ...describe(element),
        left: round(rect.left),
        right: round(rect.right),
        width: round(rect.width),
        overBy: round(Math.max(rect.right - viewportWidth, -rect.left)),
      })
    }

    const range = document.createRange()
    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT, {
      acceptNode(node) {
        const parent = node.parentElement
        if (!parent || /^(SCRIPT|STYLE|NOSCRIPT|TEXTAREA)$/.test(parent.tagName)) return NodeFilter.FILTER_REJECT
        if (parent.closest('svg')) return NodeFilter.FILTER_REJECT
        return node.nodeValue.trim() ? NodeFilter.FILTER_ACCEPT : NodeFilter.FILTER_REJECT
      },
    })
    let text = walker.nextNode()
    while (text) {
      range.selectNodeContents(text)
      for (const rect of range.getClientRects()) judge(text.parentElement, rect)
      text = walker.nextNode()
    }

    for (const element of document.body.querySelectorAll('*')) {
      if (/^(SCRIPT|STYLE|NOSCRIPT|LINK|META|TITLE)$/.test(element.tagName)) continue
      // 图形只量最外层的 svg / canvas，子孙跟着外层走
      if (element.parentElement && element.parentElement.closest('svg')) continue
      const rect = element.getBoundingClientRect()
      if (rect.width <= 0 || rect.height <= 0) continue
      judge(element, rect)
    }

    return { overflow: Array.from(seen.values()), contained: Object.fromEntries(contained) }
  }

  /** Markdown 正文里出现横向滚动条的代码块 */
  function checkCodeBlocks() {
    const scrolling = []
    for (const pre of document.querySelectorAll('.markdown-body pre')) {
      if (pre.scrollWidth > pre.clientWidth + 1) {
        scrolling.push({
          ...describe(pre),
          scrollWidth: pre.scrollWidth,
          clientWidth: pre.clientWidth,
        })
      }
    }
    return scrolling
  }

  function checkTouch(settings) {
    const viewportWidth = document.documentElement.clientWidth
    const viewportHeight = document.documentElement.clientHeight
    const candidates = new Set(document.body.querySelectorAll(`${CONTROLS}, ${POINTER}`))
    for (const element of document.body.querySelectorAll(FOCUSABLE)) {
      if (element.hasAttribute('role') || element.hasAttribute('onclick') || element.matches(POINTER)) {
        candidates.add(element)
      }
    }
    const targets = []
    const exempt = []
    for (const element of candidates) {
      const rect = element.getBoundingClientRect()
      if (!isVisible(element, rect)) continue
      // 整个在屏幕左右两侧之外的（收起的抽屉里、折叠起来的面板里）：够不着，不量
      if (rect.right <= 0 || rect.left >= viewportWidth) continue
      if (element.hasAttribute('disabled') || element.getAttribute('aria-disabled') === 'true') continue
      if (element.closest(EXEMPT)) {
        exempt.push(describe(element))
        continue
      }
      const compactRoot = element.closest(COMPACT_ROOT)
      targets.push({
        element,
        compactRoot,
        tier: compactRoot ? settings.compact : settings.standard,
        box: toBox(rect),
        visible: toBox(visibleRect(element)),
        hit: hitRect(element),
        info: describe(element),
      })
    }
    /**
     * 命中区中心是否真能接到点击。被别的东西盖住的（开着的抽屉或弹窗底下的按钮）记 false，
     * 不参与重叠与间距判断；中心在视口上下的（滚动出屏幕的）记 null——尺寸照量，命中测试做不了。
     */
    for (const target of targets) {
      const cx = target.hit.left + target.hit.w / 2
      const cy = target.hit.top + target.hit.h / 2
      target.exposed =
        cx < 0 || cx > viewportWidth || cy < 0 || cy > viewportHeight
          ? null
          : receiverAt(cx, cy, candidates) === target.element
      // 被盖住的记下最上层是谁，方便排查（开着的抽屉、弹窗，或者压在上面的浮层）
      if (target.exposed === false) {
        const top = document.elementsFromPoint(cx, cy)[0]
        target.coveredBy = top ? describe(top).path : undefined
      }
    }

    const failed = []
    const overlaps = []
    const spacing = []
    const embedded = []
    for (const target of targets) {
      const { hit, tier } = target
      if (hit.w < tier || hit.h < tier) {
        failed.push({
          ...target.info,
          tier,
          hit: { w: hit.w, h: hit.h },
          shortfall: { w: round(Math.max(0, tier - hit.w)), h: round(Math.max(0, tier - hit.h)) },
        })
      }
    }
    for (let i = 0; i < targets.length; i += 1) {
      for (let j = i + 1; j < targets.length; j += 1) {
        const a = targets[i]
        const b = targets[j]
        if (a.element.contains(b.element) || b.element.contains(a.element)) continue
        const overlapW = Math.min(a.hit.right, b.hit.right) - Math.max(a.hit.left, b.hit.left)
        const overlapH = Math.min(a.hit.bottom, b.hit.bottom) - Math.max(a.hit.top, b.hit.top)
        const sideBySide = overlapH > 0
        const stacked = overlapW > 0
        if (sideBySide && stacked) {
          const pair = embeddedAction(a, b)
          if (pair) {
            embedded.push({ holder: pair.holder.info.path, action: pair.action.info.path })
            continue
          }
          // 命中区有交集不等于互相干扰：要有一方在交集里确实接到点击，并且压到的是对方可见盒子的一部分
          const left = Math.max(a.hit.left, b.hit.left)
          const right = Math.min(a.hit.right, b.hit.right)
          const top = Math.max(a.hit.top, b.hit.top)
          const bottom = Math.min(a.hit.bottom, b.hit.bottom)
          const winner = samplePoints(left, right, top, bottom).find(([x, y]) => {
            const receiver = receiverAt(x, y, candidates)
            if (receiver === a.element) return b.exposed === true && inside(x, y, b.visible)
            if (receiver === b.element) return a.exposed === true && inside(x, y, a.visible)
            return false
          })
          if (winner) {
            const [wx, wy] = winner
            const aWins = receiverAt(wx, wy, candidates) === a.element
            // 开着的菜单、下拉列表、对话框压在下面的目标上是有意为之（浮层本来就盖住底下的内容）
            if ((aWins ? a : b).element.closest(POPOVER)) continue
            overlaps.push({
              winner: (aWins ? a : b).info.path,
              covered: (aWins ? b : a).info.path,
              area: round((right - left) * (bottom - top)),
            })
          }
          continue
        }
        if (
          a.exposed === true &&
          b.exposed === true &&
          a.compactRoot &&
          a.compactRoot === b.compactRoot &&
          (sideBySide || stacked)
        ) {
          const gap = round(sideBySide ? -overlapW : -overlapH)
          if (gap < settings.compactGap) {
            spacing.push({ a: a.info.path, b: b.info.path, gap })
          }
        }
      }
    }
    return {
      checked: targets.length,
      exempt: exempt.length,
      covered: targets.filter((target) => target.exposed === false).length,
      offscreen: targets.filter((target) => target.exposed === null).length,
      coveredTargets: targets
        .filter((target) => target.exposed === false)
        .map((target) => ({
          ...target.info,
          hit: { w: target.hit.w, h: target.hit.h },
          coveredBy: target.coveredBy,
        })),
      failed,
      overlaps,
      spacing,
      embedded,
      tiers: {
        standard: targets.filter((target) => target.tier === settings.standard).length,
        compact: targets.filter((target) => target.tier === settings.compact).length,
      },
    }
  }

  /** 抽样字号：Markdown 正文与输入框基础类（计划 §3.2、§3.3 的数值） */
  function sampleFonts() {
    const sizes = (selector) =>
      Array.from(new Set(Array.from(document.querySelectorAll(selector)).map((node) => getComputedStyle(node).fontSize)))
    return {
      markdownBody: sizes('.markdown-body'),
      chatInput: sizes('.chat-input-base'),
    }
  }

  function audit(overrides = {}) {
    const settings = { ...DEFAULTS, ...overrides }
    const viewportWidth = document.documentElement.clientWidth
    const viewportHeight = document.documentElement.clientHeight
    const { overflow, contained } = checkOverflow(viewportWidth, settings.tolerance)
    const codeScrolling = checkCodeBlocks()
    const touch = settings.touch ? checkTouch(settings) : null
    const page = {
      scrollWidth: document.documentElement.scrollWidth,
      clientWidth: viewportWidth,
      overflowBy: Math.max(0, document.documentElement.scrollWidth - viewportWidth),
    }
    const ok =
      overflow.length === 0 &&
      codeScrolling.length === 0 &&
      page.overflowBy <= 0 &&
      (!touch || (touch.failed.length === 0 && touch.overlaps.length === 0 && touch.spacing.length === 0))

    const report = {
      ok,
      viewport: {
        width: viewportWidth,
        height: viewportHeight,
        coarse: typeof matchMedia === 'function' ? matchMedia('(pointer: coarse)').matches : null,
      },
      summary: {
        overflow: overflow.length,
        contained,
        codeScrolling: codeScrolling.length,
        page,
        touch: touch
          ? {
              checked: touch.checked,
              exempt: touch.exempt,
              covered: touch.covered,
              offscreen: touch.offscreen,
              failed: touch.failed.length,
              overlaps: touch.overlaps.length,
              spacing: touch.spacing.length,
              embedded: touch.embedded.length,
            }
          : null,
        fonts: sampleFonts(),
      },
      overflow,
      codeScrolling,
      touch,
    }

    const lines = [
      `[移动端体检] 视口 ${viewportWidth}×${viewportHeight} 触屏=${report.viewport.coarse} → ${ok ? '通过' : '不通过'}`,
      `  横向溢出 ${overflow.length} 项（容器内 ${Object.values(contained).reduce((sum, count) => sum + count, 0)} 处不计）` +
        (Object.keys(contained).length ? `：${JSON.stringify(contained)}` : ''),
      `  带横向滚动条的代码块 ${codeScrolling.length} 项`,
      `  页面级横向溢出 ${round(page.overflowBy)}px`,
    ]
    if (touch) {
      lines.push(
        `  触点：量了 ${touch.checked} 个（44 档 ${touch.tiers.standard}、24 档 ${touch.tiers.compact}），豁免 ${touch.exempt} 个，` +
          `被开着的抽屉或弹窗盖住 ${touch.covered} 个、滚出屏幕 ${touch.offscreen} 个；不达标 ${touch.failed.length}、命中区压到邻居 ${touch.overlaps.length}、` +
          `24 档间距不足 ${touch.spacing.length}、叠在输入框或列表行里的动作按钮 ${touch.embedded.length} 个（不算重叠）`,
      )
    }
    lines.push(`  字号：Markdown 正文 ${report.summary.fonts.markdownBody.join(' / ') || '—'}，输入框 ${report.summary.fonts.chatInput.join(' / ') || '—'}`)
    console.log(lines.join('\n'))

    return report
  }

  window.__novaiMobileAudit = audit
  return audit()
})()
