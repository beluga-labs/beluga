// Loaded first in each Node process of a verify run: the app shows the account's and the computer's
// name, and the pictures go to pull requests.
const os = require('node:os');
const { syncBuiltinESMExports } = require('node:module');

const { userInfo } = os;
os.userInfo = (options) => ({ ...userInfo(options), username: 'sam' });
os.hostname = () => 'demo-computer';
syncBuiltinESMExports();
