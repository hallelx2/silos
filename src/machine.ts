/** The life of a send. The migration enforces the same list, and a test keeps the two equal. */
export const SEND_MOVES = {
  waiting: ["claimed", "cancelled", "expired"], //  emailed, money set aside in the silo
  claimed: ["review", "sending", "cancelled", "expired"], // email proven, no account to pay yet
  review: ["sending", "cancelled", "expired", "returning"], // account holder's name differs; the sender decides
  sending: ["paid", "failed"], //                    past this point it cannot be cancelled
  failed: ["sending", "review", "returning"], //     nothing arrived; fix the account or take it back
  returning: ["returned"],
  paid: [],
  returned: [],
  cancelled: [],
  expired: [],
} as const satisfies Record<string, readonly string[]>;

export type SendStatus = keyof typeof SEND_MOVES;
