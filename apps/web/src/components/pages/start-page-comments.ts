import { createWaitingPageComments } from "@rakazo/core";
import { startPageCommentCode } from "../../lib/pages/page-comments";
import { PageCommentSend } from "../../pages/shell/composer/PageCommentSend";
import { PageCommentPill } from "../../pages/shell/composer/page-comment-pill";

startPageCommentCode({ createWaitingPageComments, PageCommentPill, PageCommentSend });
