import test from 'node:test';
import assert from 'node:assert/strict';
import { ANONYMOUS_USER, publicAuthor, storedAnonymity } from '../communityAuthor.js';

const asha = {
  _id: 'u1',
  firstName: 'Asha',
  lastName: 'Rao',
  profilePicture: 'https://x/users/u1/a.jpg',
  anonymousCommunityMode: false,
};

test('a named item shows others the first name and nothing else', () => {
  assert.deepEqual(publicAuthor({ author: asha, isAnonymous: false }), {
    isAnonymous: false,
    userId: { firstName: 'Asha', lastName: '', profilePicture: null },
  });
});

test('nothing about the author leaves an anonymous item', () => {
  const shown = publicAuthor({ author: asha, isAnonymous: true });
  assert.deepEqual(shown, { isAnonymous: true, userId: ANONYMOUS_USER });
  assert.doesNotMatch(JSON.stringify(shown), /Asha|Rao|u1/);
});

test('turning anonymous mode on hides names on older posts too', () => {
  const author = { ...asha, anonymousCommunityMode: true };
  assert.deepEqual(publicAuthor({ author, isAnonymous: false }).userId, ANONYMOUS_USER);
});

test('unknown means anonymous: no flag, no setting, or a deleted account', () => {
  assert.equal(publicAuthor({ author: asha }).isAnonymous, true);
  assert.equal(
    publicAuthor({ author: { firstName: 'Asha' }, isAnonymous: false }).isAnonymous,
    true,
  );
  assert.deepEqual(publicAuthor({ author: null, isAnonymous: false }).userId, ANONYMOUS_USER);
});

test('the author sees their own item marked, with how others see it', () => {
  const own = publicAuthor({ author: asha, isAnonymous: true, isOwn: true });
  assert.equal(own.isAnonymous, true);
  assert.equal(own.userId.isOwn, true);
  assert.equal('anonymousCommunityMode' in own.userId, false);
});

test('what gets stored: the mode wins over the request', () => {
  assert.equal(storedAnonymity(false, asha), false);
  assert.equal(storedAnonymity(true, asha), true);
  assert.equal(storedAnonymity(false, { anonymousCommunityMode: true }), true);
  assert.equal(storedAnonymity(false, {}), true);
});
