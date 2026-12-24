import { connect as connectSftp } from "edgeport/sftp";
import { fingerprint } from "edgeport/ssh";
import { createAltareSshBridge } from "./bridge-core.js";

export default createAltareSshBridge({ connectSftp, fingerprint });
