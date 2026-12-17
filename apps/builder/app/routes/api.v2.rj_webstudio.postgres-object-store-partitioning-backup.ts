import type { ActionFunctionArgs, LoaderFunctionArgs } from "@remix-run/node";
import {
  handleStoragePartitionAction,
  handleStoragePartitionLoader,
} from "../../../../db/storage/postgres_object_store_partitioning_backup_adapter";

export const loader = async ({
  request,
}: LoaderFunctionArgs): Promise<Response> => {
  return handleStoragePartitionLoader(request);
};

export const action = async ({
  request,
}: ActionFunctionArgs): Promise<Response> => {
  return handleStoragePartitionAction(request);
};
