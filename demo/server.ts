// A stand-in model for trying the web page without one.
import {startFakeLLM} from "../test/fake-llm.ts";
import {demoReply} from "./reply.ts";

const { close } = await startFakeLLM(demoReply, { host: "0.0.0.0", port: 8099, delay: 30 });
process.once("SIGTERM", close).once("SIGINT", close);
