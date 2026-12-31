// Гарантує порядок повідомлень у брокері.
//
// aedes 2.2 перед розсилкою асинхронно зберігає retained- і QoS 1-повідомлення. Звичайне
// повідомлення, що прийшло слідом, обганяє їх, і захист від дублікатів відкидає ті, що
// запізнилися: наприклад, стан пристрою губиться, якщо одразу за ним іде телеметрія.
// Тому наступна публікація починається лише тоді, коли попередня пішла в розсилку.
export function keepOrder(broker) {
  const publish = broker.publish.bind(broker);
  const emit = broker.mq.emit.bind(broker.mq);
  let queue = Promise.resolve();
  let current = null; // { topic, release } публікації, що зараз готується

  broker.mq.emit = (packet, done) => {
    emit(packet, done);
    if (current?.topic === packet.topic) current.release();
  };

  broker.publish = (packet, client, done) => {
    if (typeof client === 'function') [client, done] = [null, client];
    queue = queue.then(() => new Promise((release) => {
      current = { topic: packet.topic, release };
      publish(packet, client, (...args) => {
        release(); // помилка до розсилки теж звільняє чергу
        done?.(...args);
      });
    }));
  };
}
