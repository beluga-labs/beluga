import { describe } from 'vitest';
import { MEMBER, cleanUp, moves } from './own-computers.js';

cleanUp();
describe('a worktree that goes to a factory, as a member', () => moves(MEMBER));
