import {
  emitSubscriptionChanged,
  onSubscriptionChanged,
} from "../subscriptionEvents";
import type { Community } from "../../core/model";

describe("subscriptionEvents", () => {
  it("fans out to every listener until unsubscribed", () => {
    const a = jest.fn();
    const b = jest.fn();
    const offA = onSubscriptionChanged(a);
    const offB = onSubscriptionChanged(b);
    emitSubscriptionChanged({ communityId: "x", subscribed: true });
    expect(a).toHaveBeenCalledWith({ communityId: "x", subscribed: true });
    expect(b).toHaveBeenCalledTimes(1);
    offA();
    emitSubscriptionChanged({ communityId: "y", subscribed: false });
    expect(a).toHaveBeenCalledTimes(1);
    expect(b).toHaveBeenCalledTimes(2);
    offB();
  });

  it("hands on the community as it is after the change", () => {
    const heard = jest.fn();
    const off = onSubscriptionChanged(heard);
    const community = { id: "x", subscription: "none" } as Community;
    emitSubscriptionChanged({ communityId: "x", subscribed: true, community });
    expect(heard).toHaveBeenCalledWith({
      communityId: "x",
      subscribed: true,
      community: { id: "x", subscription: "subscribed" },
    });
    off();
  });

  it("a throwing listener doesn't starve the others", () => {
    const bad = jest.fn(() => {
      throw new Error("boom");
    });
    const good = jest.fn();
    const off1 = onSubscriptionChanged(bad);
    const off2 = onSubscriptionChanged(good);
    expect(() =>
      emitSubscriptionChanged({ communityId: "z", subscribed: true }),
    ).not.toThrow();
    expect(good).toHaveBeenCalled();
    off1();
    off2();
  });
});
