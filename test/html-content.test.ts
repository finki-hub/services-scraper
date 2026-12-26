import { describe, expect, it } from 'vitest';

import { formatHtmlContent } from '../src/utils/html-content.js';

const BASE = 'https://finki.ukim.mk/announcements/objava/';
const format = (html: string) => formatHtmlContent(html, BASE);

describe('formatHtmlContent', () => {
  it('keeps lines and list items', () => {
    expect(
      format(
        '<div>Прв  ред</div>\n<p>Втор<br/>трет</p><p>&nbsp;</p><ul><li>една</li><li><p>две</p></li><li></li></ul>',
      ),
    ).toStrictEqual({
      links: '',
      text: 'Прв ред\nВтор\nтрет\n- една\n- две',
    });
  });

  it('keeps links in the text and lists documents by name', () => {
    expect(
      format(
        '<p>На следниот<a href="/wp-content/uploads/lista%20(1).pdf"> линк</a> е листата, а <a href="https://example.com/?utm_source=x&id=1">овде</a> пријавата.</p>',
      ),
    ).toStrictEqual({
      links:
        '📄 [lista （1）.pdf](https://finki.ukim.mk/wp-content/uploads/lista%20%281%29.pdf)',
      text: 'На следниот [линк](https://finki.ukim.mk/wp-content/uploads/lista%20%281%29.pdf) е листата, а [овде](https://example.com/?id=1) пријавата.',
    });
  });

  it('lists links that are cut from the text once', () => {
    const link = '<a href="https://forms.example/abc">Пријава</a>';
    const { links, text } = format(
      `<p>${'а'.repeat(600)}</p><p>${link} ${link}</p>`,
    );

    expect(text).toBe(`${'а'.repeat(500)}...`);
    expect(links).toBe('🔗 [Пријава](https://forms.example/abc)');
  });

  it('labels links shown as addresses with where they really lead', () => {
    expect(
      format(
        '<a href="https://real.example/a?fbclid=1">https://bank.example</a>',
      ).text,
    ).toBe('[real.example/a](https://real.example/a)');
  });

  it('leaves out tables but keeps their links', () => {
    expect(
      format(
        '<p>Одлука</p><table><tr><td>Име Презиме</td><td><a href="/a.pdf">Решение</a></td></tr></table>',
      ),
    ).toStrictEqual({
      links: '📄 [a.pdf](https://finki.ukim.mk/a.pdf)',
      text: 'Одлука',
    });
  });

  it('ignores links that do not lead to a page', () => {
    expect(
      format(
        '<a href="mailto:a@b.mk">a@b.mk</a> <a href="#x">горе</a> <a href="javascript:x()">код</a> <a href="https://a.mk"><img src="x.png"></a>',
      ),
    ).toStrictEqual({ links: '', text: 'a@b.mk горе код' });
  });

  it('stays within the message limit with many long links', () => {
    const { links, text } = format(
      Array.from(
        { length: 60 },
        (_, index) =>
          `<a href="https://example.com/${index}/${'x'.repeat(200)}.pdf">л</a>`,
      ).join(' '),
    );

    expect(text.length + links.length).toBeLessThan(2_700);
    expect(text.slice(-4)).toBe(')...');
  });
});
