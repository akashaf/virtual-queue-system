// Customer-page strings. Keys are added by the slices that use them.
export const en = {
  langToggleLabel: "Language",
  shopUnavailable: "This shop isn't accepting customers right now",

  // Join form
  waitingNow: "{count} waiting now",
  waitingNowOne: "1 person waiting now",
  waitingNowNone: "Nobody is waiting",
  nameLabel: "Your name",
  namePlaceholder: "e.g. Ali",
  nameRequired: "Please enter your name",
  nameTooLong: "Please use 30 characters or fewer",
  privacyNotice:
    "Only the shop sees your name, and we delete it 30 days after your visit.",
  joinButton: "Join queue",

  // iPhone install gate
  installTitle: "Add this page to your Home Screen to join",
  installWhy:
    "On iPhone, your turn alert only reaches a locked phone if you join from the Home Screen.",
  openInSafariTitle: "Open this page in Safari first",
  openInSafariHelp:
    "This browser can't add the page to your Home Screen. Open the menu and choose Open in Safari, or copy the link into Safari. Then:",
  installStepShare: "Tap the Share button",
  installStepAdd: "Choose Add to Home Screen",
  installStepOpen: "Open it from your Home Screen and join there",

  // Joining
  joining: "Joining the queue…",
  leaving: "Leaving the queue…",
  tryAgain: "Try again",

  // Why a join did not work
  queueFull: "Queue full, please check back soon",
  joiningClosed: "{shop} isn't taking new joins right now. Scan again when it opens.",
  lastCallClosed: "Shop is closing soon, not taking new customers",
  alreadyInQueue: "You're already in this queue on this phone",
  joinFailed: "Something went wrong. Please try again.",
  joinBanned: "You've missed 3 turns here recently. You can join again on {date}.",

  // Waiting
  yourNumber: "Your number",
  youAreNext: "You're next",
  aheadOfYouOne: "1 person ahead of you",
  aheadOfYou: "{count} people ahead of you",
  estimatedWait: "Estimated wait: {min}–{max} min",
  estimatedWaitAbout: "Estimated wait: about {minutes} min",
  inPersonNote: "Customers waiting in person may be served in between",
  headBackNow: "Head back to the shop now",
  notCallingYetFirst: "You're first in line. We'll alert you when the shop starts calling",
  notCallingYet: "The shop hasn't started calling yet. Your place in line is kept",
  outOfDateTitle: "Not up to date",
  outOfDateAsOf: "As of {time}. Trying again…",
  retry: "Retry",
  headsUpTitle: "⏰ Almost your turn",

  // Called, and done
  yourTurn: "It's your turn",
  goToCounter: "Go to the counter",
  stopAlert: "Stop the alert",
  calledTitle: "🔔 Your turn!",
  servedThanks: "Thanks! See you next time",

  // Leaving
  leaveQueue: "Leave queue",
  leaveConfirmTitle: "Leave the queue?",
  leaveConfirmBody:
    "You'll lose your place. If you join again, you'll go to the back of the queue.",
  leaveConfirmStay: "Stay in the queue",
  leaveConfirmLeave: "Leave",

  // Push alerts
  inAppBrowserWarning: "Open in Chrome/Safari to get alerts",
  pushExplainTitle: "Get an alert when it's your turn",
  pushExplainBody:
    "Allow notifications and we'll alert you when it's almost your turn — even if your screen is locked or this page is closed.",
  pushExplainAllow: "Turn on alerts",
  pushExplainNotNow: "No thanks, sound only",
  pushOn: "Alerts are on — we'll notify you",
  keepPageOpen: "Keep this page open, we'll alert you with sound",
  mediaVolumeHint:
    "The sound plays at your media volume, not your ringer, so turn the volume up.",

  // Push notifications: the Shop's name is the title, these are the text
  pushHeadsUp: "Queue alert: you're nearly next ({number}). Please head back to the shop now.",
  pushCalled: "Queue alert: it's your turn ({number}). Please go to the counter now.",
  pushLastCall:
    "Queue alert: the shop is closing soon. Open the page to stay in the queue or move to the next day.",
  pushShopClosed: "Queue alert: the shop has closed for today. Thank you for waiting.",

  // Last Call and Close Shop
  lastCallChoiceTitle: "Shop is closing soon",
  lastCallChoiceBody:
    "Move to the next day's queue, or stay today? If you stay, you may not be served.",
  choiceCarry: "Move to next day",
  choiceStay: "Stay today",
  choiceChangeNote: "You can change this until the shop closes.",
  savingChoice: "Saving your choice…",
  choiceUnavailable: "That choice isn't available any more",
  carriedOverBadge: "Moved from previous day",
  shopClosedTitle: "Shop closed, sorry, come back tomorrow",

  // How else a Ticket can end
  noShowTitle: "You missed your turn",
  noShowBanWarning:
    "Miss one more turn here in the next 30 days and you won't be able to join for 30 days.",
  joinAgain: "Join again",
  leftTitle: "You left the queue",
  removedTitle: "Your ticket was removed",
  ticketGone: "That ticket has already ended",

  // A Customer who edited the URL and landed on the Owner's sign-in page
  scanAtShop: "Waiting for a haircut? Scan the QR code at the shop.",
};

export type Dictionary = Record<keyof typeof en, string>;
