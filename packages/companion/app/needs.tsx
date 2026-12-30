import { Redirect } from 'expo-router';

/** What needs you is in the inbox now (a link from an older notification or widget still lands). */
export default function Needs() {
  return <Redirect href="/inbox" />;
}
