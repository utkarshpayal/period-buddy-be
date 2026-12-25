/**
 * Who a community post or comment appears to be from. Pure, unit-tested.
 *
 * A name shows only when both are true: the item was posted by name
 * (`isAnonymous: false`) and its author's anonymous mode is off right now.
 * So switching the mode on also hides the name on everything already posted.
 * Even then others get the first name only: no surname, photo or account id.
 */
export const ANONYMOUS_USER = { firstName: 'Anonymous', lastName: '', profilePicture: null };

/** The author fields to populate. Never send `anonymousCommunityMode` out. */
export const AUTHOR_FIELDS = 'firstName lastName profilePicture anonymousCommunityMode';

/** Members are anonymous unless they switched it off. */
export const isAnonymousMode = (user) => user?.anonymousCommunityMode !== false;

/** What to store for a new item: the mode always wins over the request. */
export const storedAnonymity = (requestedAnonymous, user) =>
  requestedAnonymous !== false || isAnonymousMode(user);

/**
 * `author` is the populated user (or null if the account is gone).
 * Returns `{ isAnonymous, userId }` for the client; `userId.isOwn` marks the
 * viewer's own item.
 */
export const publicAuthor = ({ author, isAnonymous, isOwn = false }) => {
  const plain = author?.toObject ? author.toObject() : author;
  const firstName = typeof plain?.firstName === 'string' ? plain.firstName.trim() : '';
  const hidden = isAnonymous !== false || isAnonymousMode(plain) || !firstName;
  if (isOwn) {
    return {
      isAnonymous: hidden,
      userId: {
        firstName,
        lastName: plain?.lastName || '',
        profilePicture: plain?.profilePicture || null,
        isOwn: true,
      },
    };
  }
  return {
    isAnonymous: hidden,
    userId: hidden ? ANONYMOUS_USER : { firstName, lastName: '', profilePicture: null },
  };
};
