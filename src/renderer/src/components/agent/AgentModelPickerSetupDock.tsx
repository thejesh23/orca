import { useEffect, useLayoutEffect, useRef, useState, type ReactNode, type RefObject } from 'react'
import { Popover, PopoverAnchor, PopoverContent } from '@/components/ui/popover'
import { MENU_SURFACE_CLASS } from '@/components/ui/menu-surface'
import { cn } from '@/lib/class-names'
import { handleModelPickerSetupEnter } from './AgentModelPickerSetup'

const CARD_ALIGN_OFFSET = -6
const CARD_VIEWPORT_PADDING = 8
const CARD_SLIDE_TRANSITION =
  'transform 120ms cubic-bezier(0.22, 1, 0.36, 1), opacity 90ms ease-out'
const CARD_FADE_TRANSITION = 'opacity 90ms ease-out'

/** Popper parks what it has yet to place at -200%. */
const unplaced = (element: HTMLElement): boolean =>
  Boolean(
    element
      .closest<HTMLElement>('[data-radix-popper-content-wrapper]')
      ?.style.transform.includes('-200%')
  )

/** False while the menu itself has no place yet: a card put beside it now would fly in from there. */
function syncSetupCardPosition(
  card: HTMLDivElement | null,
  root: HTMLDivElement | null,
  anchor: HTMLDivElement | null,
  wasVisible: RefObject<boolean>,
  animate: boolean
): boolean {
  const setupEl = card?.querySelector<HTMLElement>('[data-agent-model-setup]')
  if (!card || !root || !anchor || !setupEl || setupEl.childElementCount === 0) {
    wasVisible.current = false
    return true
  }
  const rootRect = root.getBoundingClientRect()
  const originTop = card.parentElement?.getBoundingClientRect().top ?? rootRect.top
  if (unplaced(root) || unplaced(card)) {
    wasVisible.current = false
    return false
  }
  const rowRect = anchor.getBoundingClientRect()
  const listRect = root.querySelector('[cmdk-list]')?.getBoundingClientRect()
  const rowTop = listRect
    ? Math.max(listRect.top, Math.min(rowRect.top, listRect.bottom - rowRect.height))
    : rowRect.top
  const cardHeight = card.offsetHeight
  const rawY = rowTop - originTop + CARD_ALIGN_OFFSET
  const minY = CARD_VIEWPORT_PADDING - originTop
  const maxY = Math.max(minY, window.innerHeight - CARD_VIEWPORT_PADDING - cardHeight - originTop)
  const y = Math.round(Math.max(minY, Math.min(rawY, maxY)))
  const shouldSlide =
    animate && wasVisible.current && !window.matchMedia('(prefers-reduced-motion: reduce)').matches
  card.style.transition = shouldSlide ? CARD_SLIDE_TRANSITION : CARD_FADE_TRANSITION
  card.style.transform = `translate3d(0, ${y}px, 0)`
  wasVisible.current = true
  return true
}

/** Places the setup beside the anchor row in a popover, or stacked under the list when narrow. */
export function AgentModelPickerSetupDock({
  beside,
  rootRef,
  anchorRef,
  anchorKey,
  label,
  hasQuery,
  onClose,
  children
}: {
  beside: boolean
  rootRef: RefObject<HTMLDivElement | null>
  anchorRef: RefObject<HTMLDivElement | null>
  anchorKey: string | undefined
  label: string | undefined
  hasQuery: boolean
  onClose: () => void
  children: ReactNode
}): React.JSX.Element | null {
  // Its popover mounts it a commit late, so placing it waits for the element itself.
  const [card, setCard] = useState<HTMLDivElement | null>(null)
  const wasVisible = useRef(false)
  useLayoutEffect(() => {
    if (!beside || !card) {
      wasVisible.current = false
      return
    }
    let frame = 0
    const place = (animate: boolean): void => {
      if (!syncSetupCardPosition(card, rootRef.current, anchorRef.current, wasVisible, animate)) {
        frame = requestAnimationFrame(() => place(false))
      }
    }
    place(true)
    return () => cancelAnimationFrame(frame)
  }, [beside, card, rootRef, anchorRef, anchorKey, children])
  useEffect(() => {
    if (!beside) {
      return
    }
    const list = rootRef.current?.querySelector('[cmdk-list]')
    if (!list) {
      return
    }
    const onScroll = (): void => {
      syncSetupCardPosition(card, rootRef.current, anchorRef.current, wasVisible, false)
    }
    list.addEventListener('scroll', onScroll, { passive: true })
    return () => list.removeEventListener('scroll', onScroll)
  }, [beside, card, rootRef, anchorRef])
  if (beside) {
    return (
      <Popover open>
        <PopoverAnchor virtualRef={rootRef} />
        <PopoverContent
          tone="bare"
          side="right"
          align="start"
          sideOffset={12}
          collisionPadding={8}
          className="z-[70] w-52"
          aria-label={label}
          onOpenAutoFocus={(event) => event.preventDefault()}
          onCloseAutoFocus={(event) => event.preventDefault()}
          onKeyDownCapture={(event) => handleModelPickerSetupEnter(event, onClose)}
          // It is part of the menu, whose first Escape clears the search.
          onEscapeKeyDown={(event) => {
            event.preventDefault()
            if (!hasQuery) {
              onClose()
            }
          }}
        >
          <div
            ref={setCard}
            data-agent-model-setup-card=""
            className={cn(
              'pointer-events-auto w-52 overflow-hidden will-change-transform has-[[data-agent-model-setup]:empty]:pointer-events-none has-[[data-agent-model-setup]:empty]:opacity-0',
              MENU_SURFACE_CLASS,
              !children && 'pointer-events-none opacity-0'
            )}
          >
            {children}
          </div>
        </PopoverContent>
      </Popover>
    )
  }
  return children ? (
    <div className="shrink-0 border-t border-border has-[[data-agent-model-setup]:empty]:hidden">
      {children}
    </div>
  ) : null
}
