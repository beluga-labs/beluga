// The app is app.json. A trial build (`npm run apk:trial`, BELUGA_TRIAL=1) is an app of its own beside it: another id,
// name and link scheme, so it never replaces the Beluga on a phone, nor reads what that one keeps. The build for a
// browser (scripts/build-web.mjs, BELUGA_COMPANION_WEB=1) lives under /companion on the computer's web port.
const trial = (config) => ({ ...config, name: 'Beluga Trial', scheme: 'beluga-trial', android: { ...config.android, package: `${config.android.package}.trial` }, ios: { ...config.ios, bundleIdentifier: `${config.ios.bundleIdentifier}.trial` } });
const web = (config) => ({ ...config, experiments: { ...config.experiments, baseUrl: '/companion' } });
module.exports = ({ config }) => (process.env.BELUGA_TRIAL === '1' ? trial(config) : process.env.BELUGA_COMPANION_WEB === '1' ? web(config) : config);
