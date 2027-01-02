/** What the browser's socket sends where a token would go: the web port never reads it. */
export const WEB_HELLO_TOKEN = 'browser-session-cookie';

/** The session of a page in the phone app: this and the phone's id (web-access.ts). A browser's is its own id. */
export const PHONE_SESSION = 'phone:';
