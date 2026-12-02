"""DOC-28 lab checks (TSK-188): OQ 4 (raise max_deliver), OQ 5 (retention past max_deliver), JSZ shape.
Prints facts as lines `FACT <check> <key>=<value>`; the findings are written into DOC-28."""
import asyncio, json, sys, time

import nats
from nats.js.api import AckPolicy, ConsumerConfig, RetentionPolicy, StreamConfig

URL = ["nats://n1:4222", "nats://n2:4222", "nats://n3:4222"]


def fact(check, **kv):
    print("FACT", check, " ".join(f"{k}={v}" for k, v in kv.items()), flush=True)


async def drain(js, stream, durable, n=5):
    """Pull and never ack; returns the stream sequences delivered."""
    sub = await js.pull_subscribe("", durable=durable, stream=stream)
    got = []
    try:
        for m in await sub.fetch(n, timeout=1):
            got.append((m.metadata.sequence.stream, m.metadata.num_delivered))
    except (nats.errors.TimeoutError, asyncio.TimeoutError):
        pass
    return got


async def state(js, stream, durable, check, label):
    ci = await js.consumer_info(stream, durable)
    si = await js.stream_info(stream)
    try:
        await js.get_msg(stream, 1)
        kept = True
    except nats.js.errors.NotFoundError:
        kept = False
    fact(check, at=label, msg1_in_stream=kept, stream_messages=si.state.messages, first_seq=si.state.first_seq,
         ack_floor=ci.ack_floor.stream_seq, delivered=ci.delivered.stream_seq, num_pending=ci.num_pending,
         num_ack_pending=ci.num_ack_pending, num_redelivered=ci.num_redelivered)


async def past_max_deliver(js, stream, durable, check, max_deliver=2):
    """Deliver message 1 `max_deliver` times without ack, wait past ack_wait, report."""
    await js.publish(f"{stream}.x", b"poison")
    for i in range(max_deliver):
        got = await drain(js, stream, durable)
        fact(check, attempt=i + 1, got=got)
        await asyncio.sleep(1.3)  # ack_wait 1 s
    await asyncio.sleep(1.5)
    await state(js, stream, durable, check, f"after_{max_deliver}_deliveries")
    got = await drain(js, stream, durable)
    fact(check, extra_attempt_got=got)
    await state(js, stream, durable, check, "after_extra_attempt")


def cfg(name, retention):
    return StreamConfig(name=name, subjects=[f"{name}.>"], retention=retention, num_replicas=1)


def ccfg(name, **kw):
    return ConsumerConfig(durable_name=name, ack_policy=AckPolicy.EXPLICIT, ack_wait=1, max_deliver=2, **kw)


async def oq4(js):
    await js.add_stream(cfg("OQ4", RetentionPolicy.LIMITS))
    await js.add_consumer("OQ4", ccfg("c"))
    await past_max_deliver(js, "OQ4", "c", "oq4")
    await js.add_consumer("OQ4", ccfg("c"))  # no-op update with same config (control)
    c = ccfg("c"); c.max_deliver = 5
    try:
        await js.add_consumer("OQ4", c)
        fact("oq4", update_max_deliver_to=5, accepted=True)
    except Exception as e:
        fact("oq4", update_max_deliver_to=5, accepted=False, error=repr(e))
    await state(js, "OQ4", "c", "oq4", "right_after_update")
    for i in range(3):
        got = await drain(js, "OQ4", "c")
        fact("oq4", after_update_attempt=i + 1, got=got)
        await asyncio.sleep(1.3)
    await state(js, "OQ4", "c", "oq4", "after_update_attempts")


async def oq5(js):
    for ret in (RetentionPolicy.LIMITS, RetentionPolicy.WORK_QUEUE, RetentionPolicy.INTEREST):
        name = "OQ5" + ret.value.upper().replace("_", "")
        await js.add_stream(cfg(name, ret))
        await js.add_consumer(name, ccfg("c"))
        await past_max_deliver(js, name, "c", f"oq5.{ret.value}")
    # interest with two consumers: A fails, B acks
    await js.add_stream(cfg("OQ5TWO", RetentionPolicy.INTEREST))
    await js.add_consumer("OQ5TWO", ccfg("a")); await js.add_consumer("OQ5TWO", ccfg("b"))
    await js.publish("OQ5TWO.x", b"poison")
    sub = await js.pull_subscribe("", durable="b", stream="OQ5TWO")
    for m in await sub.fetch(1, timeout=2):
        await m.ack_sync()
    for _ in range(2):
        await drain(js, "OQ5TWO", "a"); await asyncio.sleep(1.3)
    await asyncio.sleep(1.5)
    await state(js, "OQ5TWO", "a", "oq5.interest_two_consumers", "a_past_max_deliver_b_acked")
    await state(js, "OQ5TWO", "b", "oq5.interest_two_consumers", "b")
    # interest: B has not acked yet when A reaches max_deliver
    await js.add_stream(cfg("OQ5TWOB", RetentionPolicy.INTEREST))
    await js.add_consumer("OQ5TWOB", ccfg("a")); await js.add_consumer("OQ5TWOB", ccfg("b"))
    await js.publish("OQ5TWOB.x", b"poison")
    for _ in range(2):
        await drain(js, "OQ5TWOB", "a"); await asyncio.sleep(1.3)
    await asyncio.sleep(1.5)
    await state(js, "OQ5TWOB", "a", "oq5.interest_two_b_unacked", "a_past_max_deliver")
    sub = await js.pull_subscribe("", durable="b", stream="OQ5TWOB")
    for m in await sub.fetch(1, timeout=2):
        await m.ack_sync()
    await asyncio.sleep(0.5)
    await state(js, "OQ5TWOB", "a", "oq5.interest_two_b_unacked", "after_b_acked")


async def jsz(js, sys_nc):
    try:
        await js.add_stream(StreamConfig(name="R3", subjects=["R3.>"], num_replicas=3))
        await js.add_consumer("R3", ConsumerConfig(durable_name="rc", ack_policy=AckPolicy.EXPLICIT))
    except Exception:
        pass  # exists (the lag run)
    for i in range(20):
        await js.publish("R3.x", b"m%d" % i)
    inbox = sys_nc.new_inbox(); replies = []
    sub = await sys_nc.subscribe(inbox)
    body = json.dumps({"accounts": True, "streams": True, "consumer": True, "config": True}).encode()
    await sys_nc.publish("$SYS.REQ.SERVER.PING.JSZ", body, reply=inbox)
    end = time.monotonic() + 2
    while time.monotonic() < end:
        try:
            replies.append(json.loads((await sub.next_msg(timeout=end - time.monotonic())).data))
        except nats.errors.TimeoutError:
            break
    fact("jsz", replies=len(replies), reply_top_keys=sorted(replies[0]) if replies else None)
    for r in replies:
        d = r["data"]
        fact("jsz", server=r["server"]["name"], server_keys=sorted(r["server"]), data_keys=sorted(d),
             meta_leader=(d.get("meta_cluster") or {}).get("leader"), meta_peers=len((d.get("meta_cluster") or {}).get("replicas", [])) + 1,
             streams=d.get("streams"), consumers=d.get("consumers"), messages=d.get("messages"),
             account_names=[a["name"] for a in d.get("account_details", [])])
        for a in d.get("account_details", []):
            for s in a.get("stream_detail", []):
                if s["name"] != "R3":
                    continue
                cl = s.get("cluster", {})
                fact("jsz.stream_R3", reply_from=r["server"]["name"], account=a["name"], stream_keys=sorted(s), cluster=json.dumps(cl),
                     state=json.dumps(s["state"]), consumer_detail=[{k: c.get(k) for k in ("name", "cluster", "delivered", "ack_floor", "num_pending")} for c in s.get("consumer_detail", [])])


async def main():
    nc = await nats.connect(URL, user="app", password="app")
    sys_nc = await nats.connect(URL, user="sys", password="sys")
    for _ in range(60):  # wait for the meta leader and a three-server R3
        try:
            await nc.jetstream().add_stream(StreamConfig(name="PROBE", num_replicas=3)); break
        except Exception:
            await asyncio.sleep(1)
    js = nc.jetstream()
    info = await sys_nc.request("$SYS.REQ.SERVER.PING.VARZ", b"{}", timeout=2)
    fact("server", version=json.loads(info.data)["data"]["version"])
    if sys.argv[1:] == ["lag"]:  # run after `docker compose stop n1`: what a replica that is behind looks like
        for i in range(50):
            await js.publish("R3.x", b"lag%d" % i)
        await jsz(js, sys_nc)
    else:
        await oq4(js); await oq5(js); await jsz(js, sys_nc)
    await nc.close(); await sys_nc.close()


asyncio.run(main())
