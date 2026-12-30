import {
  type ScraperStrategy,
  Strategy,
  StrategySchema,
} from '../lib/Scraper.js';
import { ActivitiesStrategy } from '../strategies/ActivitiesStrategy.js';
import { AnnouncementsStrategy } from '../strategies/AnnouncementsStrategy.js';
import { CalendarStrategy } from '../strategies/CalendarStrategy.js';
import { CourseStrategy } from '../strategies/CourseStrategy.js';
import { DiplomasStrategy } from '../strategies/DiplomasStrategy.js';
import { DoctoratesStrategy } from '../strategies/DoctoratesStrategy.js';
import { EduPageStrategy } from '../strategies/EduPageStrategy.js';
import { ErasmusStrategy } from '../strategies/ErasmusStrategy.js';
import { EventsStrategy } from '../strategies/EventsStrategy.js';
import { ExampleStrategy } from '../strategies/ExampleStrategy.js';
import { ExamsStrategy } from '../strategies/ExamsStrategy.js';
import { JobsStrategy } from '../strategies/JobsStrategy.js';
import { MasterDefencesStrategy } from '../strategies/MasterDefencesStrategy.js';
import { MastersStrategy } from '../strategies/MastersStrategy.js';
import { MonStrategy } from '../strategies/MonStrategy.js';
import { NewCoursesStrategy } from '../strategies/NewCoursesStrategy.js';
import { PartnersStrategy } from '../strategies/PartnersStrategy.js';
import { ProjectsStrategy } from '../strategies/ProjectsStrategy.js';
import { TimetablesStrategy } from '../strategies/TimetablesStrategy.js';
import { ERROR_MESSAGES } from './constants.js';

const STRATEGIES: Record<Strategy, new () => ScraperStrategy> = {
  [Strategy.Activities]: ActivitiesStrategy,
  [Strategy.Announcements]: AnnouncementsStrategy,
  [Strategy.Calendar]: CalendarStrategy,
  [Strategy.Course]: CourseStrategy,
  [Strategy.Diplomas]: DiplomasStrategy,
  [Strategy.Doctorates]: DoctoratesStrategy,
  [Strategy.EduPage]: EduPageStrategy,
  [Strategy.Erasmus]: ErasmusStrategy,
  [Strategy.Events]: EventsStrategy,
  [Strategy.Example]: ExampleStrategy,
  [Strategy.Exams]: ExamsStrategy,
  [Strategy.Jobs]: JobsStrategy,
  [Strategy.MasterDefences]: MasterDefencesStrategy,
  [Strategy.Masters]: MastersStrategy,
  [Strategy.Mon]: MonStrategy,
  [Strategy.NewCourses]: NewCoursesStrategy,
  [Strategy.Partners]: PartnersStrategy,
  [Strategy.Projects]: ProjectsStrategy,
  [Strategy.Timetables]: TimetablesStrategy,
};

export const createStrategy = (strategyName: unknown): ScraperStrategy => {
  const { data: strategy, success } = StrategySchema.safeParse(strategyName);

  if (!success) {
    throw new Error(ERROR_MESSAGES.strategyNotFound);
  }

  return new STRATEGIES[strategy]();
};
