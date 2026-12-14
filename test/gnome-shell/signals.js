export function createSignals() {
  const subscriptions = new Set()

  return {
    connectObject(signal, callback, owner) {
      subscriptions.add({ signal, callback, owner })
    },
    disconnectObject(owner) {
      for (const subscription of subscriptions) {
        if (subscription.owner === owner) subscriptions.delete(subscription)
      }
    },
    emit(signal) {
      for (const subscription of subscriptions) {
        if (subscription.signal === signal) subscription.callback()
      }
    },
  }
}
