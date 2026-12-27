import type { Cheerio } from 'cheerio';

import { ContainerBuilder, heading, HeadingLevel, hyperlink } from 'discord.js';

import type { CheerioElement as Element } from '../lib/Html.js';
import type { PostData } from '../lib/Post.js';

import {
  escapeDiscordText,
  escapeLinkText,
  truncateString,
} from '../utils/components.js';
import { HtmlStrategy } from './base/HtmlStrategy.js';

const PARTNER_LABELS = ['Gold partner', 'Silver partner'] as const;
// Part of the ID, because a partner that moves to another tier is announced.
const TIER_REGEX = /^(?<tier>златен|сребрен|бронзен) партнер (?=\S)/iu;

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
    const fullName = cleanPartnerName(textContent) ?? '?';
    const tier = TIER_REGEX.exec(fullName)?.groups?.['tier'];
    let name = truncateString(fullName.replace(TIER_REGEX, ''));

    if (url && isSupportedByPartner(url)) {
      name = 'A1';
    }

    const component = new ContainerBuilder()
      .addTextDisplayComponents((textDisplayComponent) =>
        textDisplayComponent.setContent(
          url === null
            ? heading(escapeDiscordText(name), HeadingLevel.Two)
            : heading(hyperlink(escapeLinkText(name), url), HeadingLevel.Two),
        ),
      )
      .addTextDisplayComponents((textDisplayComponent) =>
        textDisplayComponent.setContent(
          tier === undefined
            ? 'Нов партнер на ФИНКИ'
            : `Нов ${tier.toLowerCase()} партнер на ФИНКИ`,
        ),
      );

    return {
      component,
      id: this.getId($element),
    };
  }
}
