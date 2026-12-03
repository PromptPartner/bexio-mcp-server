/**
 * Files and Additional Addresses tool definitions.
 * Contains MCP tool metadata for files domain.
 */

import type { Tool } from "@modelcontextprotocol/sdk/types.js";

export const toolDefinitions: Tool[] = [
  // ===== FILES =====
  {
    name: "list_files",
    description: "List files from Bexio with optional pagination",
    annotations: { readOnlyHint: true },
    inputSchema: {
      type: "object",
      properties: {
        limit: {
          type: "integer",
          description: "Maximum number of files to return (default: 50)",
          default: 50,
        },
        offset: {
          type: "integer",
          description: "Number of files to skip (default: 0)",
          default: 0,
        },
      },
    },
  },
  {
    name: "get_file",
    description: "Get a specific file's metadata by ID",
    annotations: { readOnlyHint: true },
    inputSchema: {
      type: "object",
      properties: {
        file_id: {
          type: "integer",
          description: "The ID of the file to retrieve",
        },
      },
      required: ["file_id"],
    },
  },
  {
    name: "upload_file",
    description:
      "Upload a file to Bexio and get its id/uuid (e.g. for create_bill/update_bill attachment_ids). Provide EITHER file_path (preferred: the server reads the file itself, so a PDF never passes through the conversation as base64) OR content_base64 + name + content_type. file_path works for any local path in stdio mode; in HTTP mode only inside the BEXIO_FILE_DIR directory, and not at all if that is unset. In HTTP mode the whole request is limited to 25 MiB by default (a file of about 18 MB as base64; BEXIO_HTTP_BODY_LIMIT changes it).",
    annotations: { destructiveHint: false },
    inputSchema: {
      type: "object",
      properties: {
        file_path: {
          type: "string",
          description: "Path of a local file for the server to read and upload. Mutually exclusive with content_base64.",
        },
        content_base64: {
          type: "string",
          description: "The file content encoded as base64. Mutually exclusive with file_path; requires name and content_type.",
        },
        name: {
          type: "string",
          description: "The filename including extension (e.g., 'document.pdf'). Defaults to the file_path's filename.",
        },
        content_type: {
          type: "string",
          description: "The MIME type (e.g., 'application/pdf'). With file_path it defaults from the file extension.",
        },
      },
      required: [],
    },
  },
  {
    name: "download_file",
    description:
      "Download a file's content from Bexio. Small files (<= 64 KB by default) are returned inline as a base64 string (`content_base64`). Larger files are written to a file on the server and the tool returns `file_path` instead of the base64 (this prevents context overflow). Pass `output_path` to control where the file is written, or set the BEXIO_DOWNLOAD_INLINE_MAX_BYTES env var to change the inline threshold. NOTE: in HTTP/n8n mode the returned path is on the SERVER host, not the MCP client machine.",
    annotations: { readOnlyHint: true },
    inputSchema: {
      type: "object",
      properties: {
        file_id: {
          type: "integer",
          description: "The ID of the file to download",
        },
        output_path: {
          type: "string",
          description:
            "Optional path to write the file to (on the server host). When omitted, large files go to a temp file and small files are returned inline as base64. In HTTP mode only allowed inside BEXIO_FILE_DIR (relative paths resolve against it).",
        },
      },
      required: ["file_id"],
    },
  },
  {
    name: "search_files",
    description:
      "Search files in bexio (v3.0). Searchable fields: id, uuid, created_at, name, extension, size_in_bytes, mime_type, user_id, is_archived, source_id. Files attached to bookings or bills are usually archived, so pass archived_state 'all' to include them.",
    annotations: { readOnlyHint: true },
    inputSchema: {
      type: "object",
      properties: {
        search_criteria: {
          type: "array",
          description: 'Criteria combined with AND, e.g. [{ "field": "name", "value": "Rechnung", "criteria": "like" }]',
          items: {
            type: "object",
            properties: {
              field: { type: "string" },
              value: { type: "string" },
              criteria: { type: "string", description: "=, !=, >, >=, <, <=, like, not_like, in, not_in, is_null, not_null (default: like)" },
            },
            required: ["field", "value"],
          },
        },
        archived_state: {
          type: "string",
          enum: ["all", "archived", "not_archived"],
          description: "Include archived files: all, archived or not_archived (bexio's default when omitted)",
        },
        limit: { type: "integer", description: "Maximum number of results (default: 50)", default: 50 },
        offset: { type: "integer", description: "Number of results to skip (default: 0)", default: 0 },
      },
      required: ["search_criteria"],
    },
  },
  {
    name: "get_file_usage",
    description:
      "Show where a file is used in bexio: a list of { id, ref_class, document_nr, description } (e.g. ref_class 'journal_entry' with the manual entry id). An empty list means the file is attached to nothing.",
    annotations: { readOnlyHint: true },
    inputSchema: {
      type: "object",
      properties: {
        file_id: { type: "integer", description: "The ID of the file" },
      },
      required: ["file_id"],
    },
  },
  {
    name: "get_file_preview",
    description:
      "Get bexio's preview image of a file (a JPEG, also for PDFs: the first page). Small previews are returned inline as base64; larger ones are written to a file and the path is returned. Pass output_path to choose the location (in HTTP mode only inside BEXIO_FILE_DIR).",
    annotations: { readOnlyHint: true },
    inputSchema: {
      type: "object",
      properties: {
        file_id: { type: "integer", description: "The ID of the file" },
        output_path: { type: "string", description: "Optional path to write the preview to (on the server host)" },
      },
      required: ["file_id"],
    },
  },
  {
    name: "update_file",
    description: "Update a file's metadata in Bexio",
    annotations: { destructiveHint: false },
    inputSchema: {
      type: "object",
      properties: {
        file_id: {
          type: "integer",
          description: "The ID of the file to update",
        },
        file_data: {
          type: "object",
          description: "File metadata to update (e.g., name, description)",
        },
      },
      required: ["file_id", "file_data"],
    },
  },
  {
    name: "delete_file",
    description: "Delete a file from Bexio",
    annotations: { destructiveHint: true },
    inputSchema: {
      type: "object",
      properties: {
        file_id: {
          type: "integer",
          description: "The ID of the file to delete",
        },
      },
      required: ["file_id"],
    },
  },

  // ===== ADDITIONAL ADDRESSES =====
  {
    name: "list_additional_addresses",
    description: "List additional addresses for a contact",
    annotations: { readOnlyHint: true },
    inputSchema: {
      type: "object",
      properties: {
        contact_id: {
          type: "integer",
          description: "The ID of the contact",
        },
        limit: {
          type: "integer",
          description: "Maximum number of addresses to return (default: 50)",
          default: 50,
        },
        offset: {
          type: "integer",
          description: "Number of addresses to skip (default: 0)",
          default: 0,
        },
      },
      required: ["contact_id"],
    },
  },
  {
    name: "get_additional_address",
    description: "Get a specific additional address for a contact",
    annotations: { readOnlyHint: true },
    inputSchema: {
      type: "object",
      properties: {
        contact_id: {
          type: "integer",
          description: "The ID of the contact",
        },
        address_id: {
          type: "integer",
          description: "The ID of the additional address",
        },
      },
      required: ["contact_id", "address_id"],
    },
  },
  {
    name: "create_additional_address",
    description: "Create an additional address for a contact",
    annotations: { destructiveHint: false },
    inputSchema: {
      type: "object",
      properties: {
        contact_id: {
          type: "integer",
          description: "The ID of the contact",
        },
        address_data: {
          type: "object",
          description: "The address data. Note: 'address' is a read-only computed field — use street_name + house_number instead.",
          properties: {
            name: {
              type: "string",
              description: "Name/label for the address",
            },
            street_name: {
              type: "string",
              description: "Street name (Bexio field — do NOT use 'address', it is read-only)",
            },
            house_number: {
              type: "string",
              description: "House/building number",
            },
            address_addition: {
              type: "string",
              description: "Address addition, e.g. 'Rampe B' or 'Postfach 12'",
            },
            name_addition: {
              type: "string",
              description: "Second name line",
            },
            postcode: {
              type: "string",
              description: "Postal code",
            },
            city: {
              type: "string",
              description: "City",
            },
            country_id: {
              type: "integer",
              description: "Country ID",
            },
            subject: {
              type: "string",
              description: "Subject/purpose of the address",
            },
            description: {
              type: "string",
              description: "Additional description",
            },
          },
        },
      },
      required: ["contact_id", "address_data"],
    },
  },
  {
    name: "update_additional_address",
    description: "Update an additional address for a contact",
    annotations: { destructiveHint: false },
    inputSchema: {
      type: "object",
      properties: {
        contact_id: {
          type: "integer",
          description: "The ID of the contact",
        },
        address_id: {
          type: "integer",
          description: "The ID of the additional address to update",
        },
        address_data: {
          type: "object",
          description: "The address data to update. The street is street_name + house_number; bexio's 'address' is read-only (a given 'address' string is split into those two).",
          properties: {
            name: {
              type: "string",
              description: "Name/label for the address",
            },
            street_name: {
              type: "string",
              description: "Street name without the number",
            },
            house_number: {
              type: "string",
              description: "House/building number",
            },
            address_addition: {
              type: "string",
              description: "Address addition, e.g. 'Rampe B' or 'Postfach 12'",
            },
            name_addition: {
              type: "string",
              description: "Second name line",
            },

            postcode: {
              type: "string",
              description: "Postal code",
            },
            city: {
              type: "string",
              description: "City",
            },
            country_id: {
              type: "integer",
              description: "Country ID",
            },
            subject: {
              type: "string",
              description: "Subject/purpose of the address",
            },
            description: {
              type: "string",
              description: "Additional description",
            },
          },
        },
      },
      required: ["contact_id", "address_id", "address_data"],
    },
  },
  {
    name: "search_additional_addresses",
    description: "Search additional addresses for a contact by criteria",
    annotations: { readOnlyHint: true },
    inputSchema: {
      type: "object",
      properties: {
        contact_id: {
          type: "integer",
          description: "The ID of the contact",
        },
        search_criteria: {
          type: "array",
          description: "Array of search criteria objects with field, value, and criteria properties",
          items: {
            type: "object",
            properties: {
              field: { type: "string", description: "Field name to search" },
              value: { type: "string", description: "Value to search for" },
              criteria: { type: "string", description: "Search operator (e.g., 'like', '=')", default: "like" },
            },
            required: ["field", "value"],
          },
        },
        limit: {
          type: "integer",
          description: "Maximum number of results to return (default: 50)",
          default: 50,
        },
      },
      required: ["contact_id", "search_criteria"],
    },
  },
  {
    name: "delete_additional_address",
    description: "Delete an additional address from a contact",
    annotations: { destructiveHint: true },
    inputSchema: {
      type: "object",
      properties: {
        contact_id: {
          type: "integer",
          description: "The ID of the contact",
        },
        address_id: {
          type: "integer",
          description: "The ID of the additional address to delete",
        },
      },
      required: ["contact_id", "address_id"],
    },
  },
];
