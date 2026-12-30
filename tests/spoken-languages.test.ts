import { expect, it } from 'vitest';
import { linuxLanguages, macLanguages, windowsLanguages } from '../src/core/spoken-languages.js';

it('finds Turkish on a computer that shows English: in its languages, or only on its keyboard', () => {
  const profile = '\r\nHKEY_CURRENT_USER\\Control Panel\\International\\User Profile\r\n    Languages    REG_MULTI_SZ    en-US\\0tr\r\n\r\n';
  const keyboards = '\r\nHKEY_CURRENT_USER\\Keyboard Layout\\Preload\r\n    1    REG_SZ    00000409\r\n    2    REG_SZ    0000041f\r\n';
  expect(windowsLanguages(profile, '')).toEqual(['en', 'tr']);
  expect(windowsLanguages('', keyboards)).toEqual(['en', 'tr']);
  expect(windowsLanguages('', '')).toEqual([]);

  expect(macLanguages('(\n    "en-TR",\n    "tr-TR"\n)\n', '')).toEqual(['en', 'tr']);
  const layouts = '(\n        {\n        InputSourceKind = "Keyboard Layout";\n        "KeyboardLayout ID" = "-36";\n        "KeyboardLayout Name" = "Turkish-QWERTY-PC";\n    },\n        {\n        "Bundle ID" = "com.apple.PressAndHold";\n    }\n)\n';
  expect(macLanguages('(\n    en\n)\n', layouts)).toEqual(['en', 'tr']);

  expect(linuxLanguages({ LANG: 'en_US.UTF-8', LC_TIME: 'tr_TR.UTF-8', LC_ALL: '' })).toEqual(['en', 'tr']);
  expect(linuxLanguages({ LANG: 'C.UTF-8' })).toEqual([]);
});
