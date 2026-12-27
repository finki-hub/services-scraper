import {
  bold,
  ContainerBuilder,
  heading,
  HeadingLevel,
  hyperlink,
  SeparatorSpacingSize,
} from 'discord.js';

import {
  escapeDiscordText,
  escapeLinkText,
  truncateString,
} from './components.js';

const MAX_CONTENT_LENGTH = 1_000;

export type ThesisPerson = {
  label: string;
  name: string;
};

type CreateThesisContainerParams = {
  accentColor?: number | undefined;
  content: string;
  identity: string;
  people: ThesisPerson[];
  title: string;
  typeLabel: string;
  url?: string;
};

const formatPerson = ({ label, name }: ThesisPerson): string => {
  const term = bold(`${label}:`);

  return `${term} ${escapeDiscordText(name)}`;
};

export const createThesisContainer = ({
  accentColor,
  content,
  identity,
  people,
  title,
  typeLabel,
  url,
}: CreateThesisContainerParams): ContainerBuilder => {
  const container = new ContainerBuilder();

  if (accentColor !== undefined) {
    container.setAccentColor(accentColor);
  }

  container
    .addTextDisplayComponents((textDisplayComponent) =>
      textDisplayComponent.setContent(
        `-# ${typeLabel}\n${bold(escapeDiscordText(identity))}`,
      ),
    )
    .addSeparatorComponents((separatorComponent) =>
      separatorComponent.setSpacing(SeparatorSpacingSize.Large),
    )
    .addTextDisplayComponents((textDisplayComponent) =>
      textDisplayComponent.setContent(
        heading(
          url === undefined
            ? escapeDiscordText(title)
            : hyperlink(escapeLinkText(title), url),
          HeadingLevel.Three,
        ),
      ),
    );

  if (content !== '') {
    container
      .addSeparatorComponents((separatorComponent) =>
        separatorComponent
          .setSpacing(SeparatorSpacingSize.Small)
          .setDivider(false),
      )
      .addTextDisplayComponents((textDisplayComponent) =>
        textDisplayComponent.setContent(
          escapeDiscordText(truncateString(content, MAX_CONTENT_LENGTH)),
        ),
      );
  }

  if (people.length > 0) {
    const lines = people.map((person) => formatPerson(person));

    container
      .addSeparatorComponents((separatorComponent) =>
        separatorComponent.setSpacing(SeparatorSpacingSize.Large),
      )
      .addTextDisplayComponents((textDisplayComponent) =>
        textDisplayComponent.setContent(lines.join('\n')),
      );
  }

  return container;
};
