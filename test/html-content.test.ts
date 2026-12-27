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
        '📄 [lista (1).pdf](https://finki.ukim.mk/wp-content/uploads/lista%20%281%29.pdf)',
      text: 'На следниот линк е листата, а [овде](https://example.com/?id=1) пријавата.',
    });
  });

  it('shows a document once, by its label or its name', () => {
    expect(
      format(
        '<p><a href="/a.pdf">Правилник</a>, <a href="/b.pdf">тука</a> и <a href="/a.pdf">линк</a></p>',
      ),
    ).toStrictEqual({
      links: '📄 [b.pdf](https://finki.ukim.mk/b.pdf)',
      text: '[Правилник](https://finki.ukim.mk/a.pdf), тука и [линк](https://finki.ukim.mk/a.pdf)',
    });
  });

  it('keeps the link of a document that does not fit in the list', () => {
    const href = `/${'x'.repeat(900)}.pdf`;
    const { links, text } = format(`<a href="${href}">линк</a>`);

    expect(links).toBe('');
    expect(text).toBe(`[линк](https://finki.ukim.mk${href})`);
  });

  it('leaves out a title that the text repeats', () => {
    const options = { title: 'Нов  проект' };

    expect(
      formatHtmlContent('<h2>НОВ ПРОЕКТ:</h2><p>Опис</p>', BASE, options).text,
    ).toBe('Опис');
    expect(
      formatHtmlContent('<p>Нов проект почнува</p>', BASE, options).text,
    ).toBe('Нов проект почнува');
  });

  it('links to the whole post when the text is cut', () => {
    const options = { maxLength: 10, moreUrl: 'https://a.mk/(1)' };

    expect(formatHtmlContent('<p>еден два три</p>', BASE, options).text).toBe(
      'еден два... [Прочитај повеќе](https://a.mk/%281%29)',
    );
    expect(formatHtmlContent('<p>еден два</p>', BASE, options).text).toBe(
      'еден два',
    );
  });

  it('describes a cut link by its address when its label does not', () => {
    expect(
      format(`<p>${'а'.repeat(600)}</p><a href="https://a.mk/prijava">линк</a>`)
        .links,
    ).toBe('🔗 [a.mk/prijava](https://a.mk/prijava)');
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
        '<a href="https://www.real.example/a?fbclid=1">https://bank.example</a>',
      ).text,
    ).toBe('[real.example/a](https://www.real.example/a)');
  });

  it('says that a table is on the page, unless the text is cut', () => {
    const table = '<table><tr><td>Име Презиме</td></tr></table>';
    const options = { maxLength: 20, moreUrl: BASE };
    const note = `📊 [Табелата е на страницата](${BASE})`;

    expect(formatHtmlContent(table, BASE, options)).toStrictEqual({
      links: note,
      text: '',
    });
    expect(
      formatHtmlContent(`<p>Одлука</p>${table}${table}`, BASE, options).links,
    ).toBe(`📊 [Табелите се на страницата](${BASE})`);
    expect(
      formatHtmlContent(`<p>${'збор '.repeat(9)}</p>${table}`, BASE, options)
        .links,
    ).toBe('');
    expect(
      formatHtmlContent(
        '<table><tr><td><a href="/a.pdf">Листа</a></td></tr></table>',
        BASE,
        options,
      ).links,
    ).toBe('📄 [a.pdf](https://finki.ukim.mk/a.pdf)');
  });

  it('keeps headings bold', () => {
    expect(
      format(
        '<h3><strong>Кој може?</strong></h3><p>Сите <b>студенти</b>.</p><p><strong>Рок:<br>Краен</strong> датум</p><p><b><a href="/a/">Линк</a></b></p><ul><li><b>ставка</b></li></ul>',
      ).text,
    ).toBe(
      '**Кој може?**\nСите студенти.\n**Рок:**\nКраен датум\n[Линк](https://finki.ukim.mk/a/)\n- ставка',
    );
  });

  it('does not make greetings bold, or end with a heading', () => {
    expect(
      formatHtmlContent(
        '<p><b>Почитувани,</b></p><p>Прв ред</p><p>Втор ред</p><p><b>Рок за пријава</b></p><p>Утре</p>',
        BASE,
        { maxLength: 40 },
      ).text,
    ).toBe('Почитувани,\nПрв ред\nВтор ред...');
  });

  it('does not make a text bold when most of it is', () => {
    expect(format('<b>Прв</b><br><b>Втор</b><br>трет').text).toBe(
      'Прв\nВтор\nтрет',
    );
  });

  it('turns typed lists into lists', () => {
    expect(
      format('<p>Бараме:<br>– еден<br>• <a href="/a/">два</a><br>-три</p>')
        .text,
    ).toBe('Бараме:\n- еден\n- [два](https://finki.ukim.mk/a/)\n-три');
    expect(format('<p>Ред<br>– еден</p>').text).toBe('Ред\n– еден');
  });

  it('links to embedded videos', () => {
    expect(
      format(
        '<p>Водич</p><iframe src="https://www.youtube.com/embed/JIKpgmaFuYQ?si=x"></iframe><iframe src="https://example.com/embed/JIKpgmaFuYQ"></iframe>',
      ).links,
    ).toBe('🔗 [Видео](https://www.youtube.com/watch?v=JIKpgmaFuYQ)');
  });

  it('leaves out tables but keeps their links', () => {
    expect(
      format(
        '<p>Одлука</p><table><tr><td>Име Презиме</td><td><a href="/a.pdf">Друго Име</a> <a href="/b/">Трето Име</a></td></tr></table><a href="/c/"><table><tr><td>Четврто Име</td></tr></table></a>',
      ),
    ).toStrictEqual({
      links:
        '📄 [a.pdf](https://finki.ukim.mk/a.pdf)\n🔗 [finki.ukim.mk/b/](https://finki.ukim.mk/b/)',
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

    expect(text.length + links.length).toBeLessThan(2_400);
    expect(text.slice(-4)).toBe(')...');
  });

  it('leaves out the text of malformed tables', () => {
    expect(
      format(
        '<p>Одлука</p><table>Прво Име<tr>Второ Име<a href="/b/">Трето Име</a><td>Четврто Име</td></tr></table><p>крај</p><table><tr><td>Петто Име',
      ),
    ).toStrictEqual({
      links: '🔗 [finki.ukim.mk/b/](https://finki.ukim.mk/b/)',
      text: 'Одлука\nкрај',
    });
  });

  it('removes only trackers from an address', () => {
    expect(
      format('<a href="https://a.mk/?q=a%20b&fbclid=1&flag">л</a>').text,
    ).toBe('[л](https://a.mk/?q=a%20b&flag)');
  });

  it('cuts the text without a broken emoji or an empty item', () => {
    expect(format(`<p>${'а'.repeat(499)}😀</p>`).text).toBe(
      `${'а'.repeat(499)}...`,
    );
    expect(
      format(`<p>${'а'.repeat(498)}</p><ul><li>ставка</li></ul>`).text,
    ).toBe(`${'а'.repeat(498)}...`);
  });

  it('cuts the text between words', () => {
    expect(format(`<p>${'збор '.repeat(120)}</p>`).text).toBe(
      `${'збор '.repeat(100).trim()}...`,
    );
    expect(format(`<p>${'зборови '.repeat(80)}</p>`).text).toBe(
      `${'зборови '.repeat(62).trim()}...`,
    );
  });

  it('escapes Markdown at the start of every line and in links', () => {
    expect(
      format(
        String.raw`<p>&gt;&gt;&gt; цитат</p><p>-# ситно</p><ul><li># наслов</li></ul><p>крај\<a href="https://a.mk/?q=\">линк\</a></p>`,
      ).text,
    ).toBe(
      String.raw`\>>> цитат
\-# ситно
- \# наслов
крај＼[линк＼](https://a.mk/?q=%5C)`,
    );
  });

  it('keeps words and lines apart around and inside links', () => {
    expect(
      format(
        'почеток<a href="https://a.mk/1">\n<p>прв<br>ред</p>\n</a><a href="https://a.mk/2"><div>втор</div></a><a href="https://a.mk/x%0Ay.pdf"></a>',
      ),
    ).toStrictEqual({
      links: '',
      text: 'почеток\n[прв ред](https://a.mk/1)\n[втор](https://a.mk/2)\n[a.mk/x y.pdf](https://a.mk/x%0Ay.pdf)',
    });
  });

  it('does not carry the bullet of an empty or nested item over', () => {
    expect(
      format(
        '<ul><li> </li><li><ul><li>една</li></ul></li><li><br></li></ul><p>пасус</p>',
      ).text,
    ).toBe('- една\nпасус');
  });

  it('does not read its own markers from the page', () => {
    expect(format('<p>а&#x241F;0&#x241F;б&#9252;в&#x241E;г</p>').text).toBe(
      'а0бвг',
    );
  });

  it('lists documents before other links, and no link that is shown', () => {
    const shown = '<a href="https://a.mk/shown">прикажан</a>';
    const others = Array.from(
      { length: 30 },
      (_, index) => `<a href="https://a.mk/${index}/${'x'.repeat(60)}">л</a>`,
    ).join('');
    const { links } = format(
      `<p>${shown}</p><p>${'а'.repeat(600)}</p>${shown}${others}<a href="/a.pdf">д</a>`,
    );

    expect(links.split('](', 1)).toStrictEqual(['📄 [a.pdf']);
    expect(links).not.toContain('a.mk/shown');
  });

  it('shortens long link labels only in the list', () => {
    const label = 'збор '.repeat(30).trim();
    const link = `<a href="https://a.mk/1">${label}</a>`;

    expect(format(link).text).toBe(`[${label}](https://a.mk/1)`);
    expect(format(`<p>${'а'.repeat(600)}</p>${link}`).links).toBe(
      `🔗 [${label.slice(0, 74)}...](https://a.mk/1)`,
    );
  });
});
