import { Router, type IRouter } from "express";
import healthRouter from "./health";
import linksRouter from "./links";
import archiveRouter from "./archive";

const router: IRouter = Router();

router.use(healthRouter);
router.use(linksRouter);
router.use(archiveRouter);

export default router;
