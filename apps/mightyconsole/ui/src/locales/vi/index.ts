// Vietnamese, one lazily imported chunk (DOC-26 §3.2): the same areas as English, every key in each.
import admin from "./admin.json";
import api from "./api.json";
import audit from "./audit.json";
import common from "./common.json";
import db from "./db.json";
import dialogs from "./dialogs.json";
import docker from "./docker.json";
import echo from "./echo.json";
import errors from "./errors.json";
import k8s from "./k8s.json";
import kafka from "./kafka.json";
import langgraph from "./langgraph.json";
import messaging from "./messaging.json";
import nats from "./nats.json";
import network from "./network.json";
import schemas from "./schemas.json";
import settings from "./settings.json";
import shell from "./shell.json";
import signIn from "./signIn.json";
import sshHosts from "./sshHosts.json";
import temporal from "./temporal.json";
import ui from "./ui.json";
import workspaces from "./workspaces.json";

export const VI = { admin, api, audit, common, db, dialogs, docker, echo, errors, kafka, k8s, langgraph, messaging, nats, network, schemas, settings, shell, signIn, sshHosts, temporal, ui, workspaces };
