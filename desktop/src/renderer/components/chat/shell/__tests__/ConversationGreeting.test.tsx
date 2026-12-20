import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it, vi } from 'vitest'

import { ConversationGreeting, type ConversationGreetingSuggestion } from '../ConversationGreeting'

const suggestions: ConversationGreetingSuggestion[] = [
  { id: 'first', label: 'Summarize the notes', prompt: 'Summarize the meeting notes' },
  { id: 'second', label: 'Draft a reply', prompt: 'Draft a polite reply to this email' }
]

describe('ConversationGreeting', () => {
  it('keeps the welcome avatar and title without a suggestion group', () => {
    render(<ConversationGreeting avatar="😆" title="Start a conversation" />)

    const greeting = screen.getByTestId('conversation-greeting')
    expect(greeting).toBeInTheDocument()
    expect(screen.getByRole('heading', { name: 'Start a conversation' })).toBeInTheDocument()
    expect(greeting.querySelector('[role="group"]')).not.toBeInTheDocument()
  })

  it('renders every suggestion pill with its label', () => {
    render(<ConversationGreeting avatar="😆" title="Start a conversation" suggestions={suggestions} />)

    for (const suggestion of suggestions) {
      expect(screen.getByRole('button', { name: suggestion.label })).toBeInTheDocument()
    }
  })

  it('fires onSuggestionSelect with the prompt when a pill is clicked', async () => {
    const user = userEvent.setup()
    const onSuggestionSelect = vi.fn()
    render(
      <ConversationGreeting
        avatar="😆"
        title="Start a conversation"
        suggestions={suggestions}
        onSuggestionSelect={onSuggestionSelect}
      />
    )

    await user.click(screen.getByRole('button', { name: 'Draft a reply' }))
    expect(onSuggestionSelect).toHaveBeenCalledTimes(1)
    expect(onSuggestionSelect).toHaveBeenLastCalledWith('Draft a polite reply to this email')
  })

  it('activates a focused pill from the keyboard with Enter', async () => {
    const user = userEvent.setup()
    const onSuggestionSelect = vi.fn()
    render(
      <ConversationGreeting
        avatar="😆"
        title="Start a conversation"
        suggestions={suggestions}
        onSuggestionSelect={onSuggestionSelect}
      />
    )

    const pill = screen.getByRole('button', { name: 'Summarize the notes' })
    await user.tab()
    expect(pill).toHaveFocus()
    await user.keyboard('{Enter}')
    expect(onSuggestionSelect).toHaveBeenCalledTimes(1)
    expect(onSuggestionSelect).toHaveBeenLastCalledWith('Summarize the meeting notes')
  })

  it('omits the suggestion group when the list is empty', () => {
    render(<ConversationGreeting avatar="😆" title="Start a conversation" suggestions={[]} />)

    expect(screen.queryByRole('group')).not.toBeInTheDocument()
  })
})
