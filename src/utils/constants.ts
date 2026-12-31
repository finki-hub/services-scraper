export const LOG_MESSAGES = {
  cookieInvalid: 'Cookie is invalid',
  fetchedCookie: 'Fetched cookie',
  finished: 'Finished',
  initializing: 'Initializing...',
  noNewPosts: 'No new posts',
  searching: 'Searching...',
  sentNewPosts: 'Sent new posts',
} as const;

export const ERROR_MESSAGES = {
  badResponseCode: 'Bad response code',
  configParseFailed: 'Failed to parse configuration file',
  fetchFailed: 'Failed to fetch',
  fetchParseFailed: 'Failed to parse fetch result',
  postIdsNotFound: 'Post IDs not found',
  postsNotFound: 'Posts not found',
  scraperNotFound: 'Scraper not found',
  strategyNotFound: 'Strategy not found',
} as const;

export const ACTIVITY_TYPES: Record<string, string> = {
  assign: 'Место за прикачување',
  bigbluebuttonbn: 'BigBlueButton',
  book: 'Книга',
  chat: 'Чет',
  choice: 'Анкета',
  data: 'Податок',
  feedback: 'Повратна информација',
  folder: 'Папка',
  forum: 'Форум',
  label: 'Текст',
  lesson: 'Лекција',
  page: 'Страница',
  poll: 'Анкета',
  quiz: 'Квиз',
  resource: 'Датотека',
  subsection: 'Потсекција',
  url: 'Линк',
  wiki: 'Вики',
} as const;

export const CACHE_PATH = 'cache';

// Sent with every request to the scraped sites and the CAS logins.
export const USER_AGENT =
  'finki-hub-services-scraper (+https://github.com/finki-hub/services-scraper)';

// FINKI Hub's own copy of the EduPage timetables, since EduPage does not
// answer every server.
export const TIMETABLES_API_URL = 'https://timetables-api.finki-hub.com';
