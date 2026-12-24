import type { Cheerio } from 'cheerio';

import { ContainerBuilder, heading, HeadingLevel, hyperlink } from 'discord.js';

import type { CheerioElement as Element } from '../lib/Html.js';
import type { PostData } from '../lib/Post.js';

import { escapeDiscordText, truncateString } from '../utils/components.js';
import { HtmlStrategy } from './base/HtmlStrategy.js';

const PARTNER_LABELS = ['Gold partner', 'Silver partner'] as const;

const cleanPartnerName = (name: null | string): null | string => {
  if (name === null) {
    return null;
  }

  let cleanedName = name;

  for (const label of PARTNER_LABELS) {
    cleanedName = cleanedName.replace(label, '').trim();
  }

  const result = cleanedName.replaceAll(/\s+/gu, ' ').trim();

  return result === '' ? null : result;
};

const isSupportedByPartner = (url: string): boolean => {
  try {
    const { hostname } = new URL(url, 'https://dummy-base/');
    return hostname === 'a1.mk';
  } catch {
    return false;
  }
};

export class PartnersStrategy extends HtmlStrategy {
  public idsSelector = 'a';

  public postsSelector = 'div.card, div.support, .view-id-prijateli ul > li';

  public getId($element: Cheerio<Element>): null | string {
    const url = $element.find('a').attr('href')?.trim() ?? null;

    if (url && isSupportedByPartner(url)) {
      return 'A1';
    }

    const textContent = $element.text() || null;
    return cleanPartnerName(textContent);
  }

  public getPostData($element: Cheerio<Element>): PostData {
    const url = $element.find('a').attr('href')?.trim() ?? null;

    const textContent = $element.text() || null;
    let name = escapeDiscordText(
      truncateString(cleanPartnerName(textContent) ?? '?'),
    );

    if (url && isSupportedByPartner(url)) {
      name = 'A1';
    }

    const component = new ContainerBuilder()
      .addTextDisplayComponents((textDisplayComponent) =>
        textDisplayComponent.setContent(
          url === null
            ? heading(name, HeadingLevel.Two)
            : heading(hyperlink(name, url), HeadingLevel.Two),
        ),
      )
      .addTextDisplayComponents((textDisplayComponent) =>
        textDisplayComponent.setContent('Нов партнер на ФИНКИ'),
      );

    return {
      component,
      id: this.getId($element),
    };
  }
}
