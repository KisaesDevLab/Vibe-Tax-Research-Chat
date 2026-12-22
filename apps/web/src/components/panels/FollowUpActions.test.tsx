import { describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { FOLLOW_UP_VERBS } from '../../lib/follow-up';
import { FollowUpActions } from './FollowUpActions';

const { verb, label } = FOLLOW_UP_VERBS[0]!;

describe('FollowUpActions', () => {
  it('sends only after confirmation, and stays usable afterwards', () => {
    const onPick = vi.fn();
    render(<FollowUpActions verbs={[verb]} onPick={onPick} />);
    const chip = screen.getByText(label);

    fireEvent.click(chip);
    expect(onPick).not.toHaveBeenCalled();
    fireEvent.click(screen.getByText('Cancel'));
    expect(screen.queryByText('Send')).toBeNull();

    fireEvent.click(chip);
    fireEvent.click(screen.getByText('Send'));
    expect(onPick.mock.calls).toEqual([[verb]]);
    expect(chip).toBeEnabled();
  });

  it('cannot be used while a turn is running', () => {
    render(<FollowUpActions verbs={[verb]} disabled onPick={vi.fn()} />);
    expect(screen.getByText(label)).toBeDisabled();
  });
});
