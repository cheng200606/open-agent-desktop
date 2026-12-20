import type { ReactNode } from 'react'
import { useTranslation } from 'react-i18next'

import { Button, EmojiIcon, Tooltip } from '@cherrystudio/ui'
import { AssistantAvatarImage } from '@renderer/components/Avatar/AssistantAvatarImage'
import { useChatBottomOverlayInset } from '@renderer/components/chat/layout/ChatViewportInsetContext'
import { isEmoji } from '@renderer/utils/naming'

import { useProfilePaneToggle } from '../panes/profile'

export interface ConversationGreetingSuggestion {
  id?: string
  label: string
  prompt: string
}

export interface ConversationGreetingProps {
  /** Assistant / agent avatar — an emoji glyph or an image URL. */
  avatar?: string
  avatarIcon?: ReactNode
  /** Saved emoji shown when an image `avatar` fails to load. */
  fallbackEmoji?: string
  profileName?: string
  title: string
  /** Optional starter prompts rendered as selectable pills. */
  suggestions?: ConversationGreetingSuggestion[]
  /** Fired with the selected suggestion's prompt when a pill is activated. */
  onSuggestionSelect?: (prompt: string) => void
}

/**
 * Welcome state for an empty conversation (chat or agent session).
 *
 * Deliberately distinct from `EmptyState` (no-data): this is an invitation to
 * begin, so it leads with the assistant's own avatar and a warm greeting rather
 * than a muted "no results" glyph. Centered within the space above the docked
 * composer via the bottom-overlay inset, so it reads as connected to the input.
 */
export function ConversationGreeting({
  avatar,
  avatarIcon,
  fallbackEmoji,
  profileName,
  title,
  suggestions,
  onSuggestionSelect
}: ConversationGreetingProps) {
  const { t } = useTranslation()
  const inset = useChatBottomOverlayInset()
  const profile = useProfilePaneToggle()
  const profileLabel = profileName ? t('chat.profile_pane.open', { name: profileName }) : undefined
  const avatarContent =
    avatarIcon ??
    (avatar &&
      (isEmoji(avatar) ? (
        <EmojiIcon emoji={avatar} size={48} />
      ) : (
        <AssistantAvatarImage
          src={avatar}
          alt=""
          size={48}
          className="rounded-full object-cover"
          fallback={<EmojiIcon emoji={fallbackEmoji || '🤖'} size={48} />}
        />
      )))

  const hasSuggestions = Boolean(suggestions && suggestions.length > 0)

  return (
    <div
      data-testid="conversation-greeting"
      className="flex h-full w-full flex-col items-center justify-center gap-4 px-6 text-center"
      style={{ paddingBottom: inset?.contentBottomPadding ?? 0 }}>
      {profile && profileLabel && avatarContent ? (
        <Tooltip asChild content={profileLabel} placement="top">
          <Button
            type="button"
            variant="ghost"
            size="icon-lg"
            aria-label={profileLabel}
            aria-pressed={profile.active}
            onClick={profile.toggle}
            className="pointer-events-auto size-12 rounded-full p-0 focus-visible:ring-inset">
            {avatarContent}
          </Button>
        </Tooltip>
      ) : (
        avatarContent
      )}
      <h2 className="m-0 text-2xl font-semibold tracking-tight text-foreground">{title}</h2>
      {hasSuggestions && (
        <div role="group" className="flex flex-wrap items-center justify-center gap-2">
          {suggestions!.map((suggestion) => (
            <Button
              key={suggestion.id ?? suggestion.label}
              type="button"
              variant="outline"
              onClick={() => onSuggestionSelect?.(suggestion.prompt)}
              className="rounded-2xl border bg-card px-3.5 py-2 text-sm text-foreground transition-[transform,background-color,border-color] duration-150 hover:-translate-y-0.5 hover:bg-accent motion-reduce:translate-y-0">
              {suggestion.label}
            </Button>
          ))}
        </div>
      )}
    </div>
  )
}

export default ConversationGreeting
