/**
 * A chip's name in the message box, held together so a line never breaks inside it: a word joiner
 * between its characters (no width, and no line breaks there). Without it a line could break after a
 * "…", a "-" or a "/", and the chip went to pieces over two lines. Only the box holds them: take them
 * out (`rejoined`) of anything read from it. Pure.
 */
const JOIN = '\u2060';

export const unbroken = (name: string): string => [...name].join(JOIN);

/** The words without what holds them together. */
export const rejoined = (text: string): string => text.replaceAll(JOIN, '');
