import { logger } from '../../../shared/logger'
import { getValue, setValue } from '../../../shared/dao'
import constants, { ApiSequence } from '../../../constants'
import {
  validateSchemaRetailV2,
  checkGpsPrecision,
  checkTagConditions,
  isObjectEmpty,
  hasProperty,
  checkContext,
} from '../..'
import _ from 'lodash'

export const checkSearchIncremental = (
  data: any,
  msgIdSet: any,
  schemaValidation?: boolean,
  stateless?: boolean
) => {
  const schemaErrors: Record<string, any> = {}
  const businessErrors: Record<string, any> = {}

  try {
    validateBasicStructure(data, businessErrors)

    if (schemaValidation !== false) {
      runSchemaValidation(data, schemaErrors)
    }

    if (schemaValidation !== true) {
      runBusinessChecks(data, businessErrors, msgIdSet, stateless)
    }

    return formatErrorBuckets(schemaErrors, businessErrors, stateless, schemaValidation)
  } catch (error: any) {
    logger.error(error.message)
    return { error: error.message }
  }
}

function validateBasicStructure(data: any, businessErrors: any) {
  if (!data || isObjectEmpty(data)) {
    businessErrors[ApiSequence.INC_SEARCH] = 'JSON cannot be empty'
  }
  if (
    !data.message ||
    !data.context ||
    !data.message.intent ||
    isObjectEmpty(data.message) ||
    isObjectEmpty(data.message.intent)
  ) {
    businessErrors['missingFields'] = '/context, /message, /intent or /message/intent is missing or empty'
  }
}

function runSchemaValidation(data: any, schemaErrors: any) {
  try {
    const schemaDomain = data.context.domain.split(':')[1] || 'RET11'
    const schemaValidation = validateSchemaRetailV2(schemaDomain, constants.INC_SEARCH, data)
    if (schemaValidation !== 'error') {
      Object.assign(schemaErrors, schemaValidation)
    }
  } catch (error: any) {
    logger.error(`Error in schema validation: ${error.stack}`)
  }
}

function runBusinessChecks(data: any, businessErrors: any, msgIdSet: any, stateless?: boolean) {
  const { message, context } = data

  if (!stateless) {
    try {
      logger.info(`Adding Message Id /${constants.INC_SEARCH}`)
      if (msgIdSet.has(context.message_id)) {
        businessErrors[`${ApiSequence.INC_SEARCH}_msgId`] = `Message id should not be same with previous calls`
      }
      msgIdSet.add(context.message_id)
    } catch (error: any) {
      logger.error(`!!Error while checking message id for /${constants.INC_SEARCH}, ${error.stack}`)
    }

    const onSearchContext: any = getValue(`${ApiSequence.ON_SEARCH}_context`)
    try {
      logger.info(`Comparing timestamp of /${constants.ON_SEARCH} and /${constants.INC_SEARCH}}`)
      const tmpstmp = onSearchContext?.timestamp
      if (_.gte(tmpstmp, context.timestamp)) {
        businessErrors.tmpstmp = `Timestamp for /${constants.ON_SEARCH} api cannot be greater than or equal to /${constants.INC_SEARCH} api`
      }
    } catch (error: any) {
      logger.info(
        `Error while comparing timestamp for /${constants.ON_SEARCH} and /${constants.INC_SEARCH}} api, ${error.stack}`,
      )
    }
  }

  try {
    const contextRes: any = checkContext(context, constants.SEARCH)
    setValue(`${ApiSequence.INC_SEARCH}_context`, context)
    if (!contextRes?.valid) {
      Object.assign(businessErrors, contextRes.ERRORS)
    }
  } catch (error: any) {
    logger.error(`Error in checking context for ${ApiSequence.INC_SEARCH}: ${error.stack}`)
  }

  if (!stateless && _.isEqual(data.context, getValue(`domain`))) {
    businessErrors[`Domain[${data.context.action}]`] = `Domain should be same in each action`
  }

  if (context.city !== '*') {
    businessErrors.contextCityError = 'context/city should be "*" while sending search_inc_catalog request'
  }

  try {
    const buyerFF = parseFloat(message.intent?.payment?.['@ondc/org/buyer_app_finder_fee_amount'])
    if (isNaN(buyerFF)) {
      businessErrors.payment = 'payment should have a key @ondc/org/buyer_app_finder_fee_amount'
    } else {
      setValue(`${ApiSequence.INC_SEARCH}_buyerFF`, buyerFF)
    }
  } catch (error: any) {
    logger.error(`Error in checking buyer app finder fee: ${error.stack}`)
  }

  try {
    const fulfillment = message.intent?.fulfillment
    if (fulfillment && fulfillment.end) {
      const gps = fulfillment.end?.location?.gps
      if (gps) {
        if (!checkGpsPrecision(gps)) {
          businessErrors['gpsPrecision'] =
            'fulfillment/end/location/gps coordinates must be specified with at least 4 decimal places of precision.'
        }
      } else {
        businessErrors['fulfillmentLocation'] = 'fulfillment/end/location should have a required property gps'
      }
    }
  } catch (error: any) {
    logger.error(`Error in checking fulfillment/end/location/gps: ${error.stack}`)
  }

  try {
    if (hasProperty(message.intent, 'item') && hasProperty(message.intent, 'category')) {
      if (!businessErrors.intent) {
        businessErrors.intent = {}
      }
      businessErrors.intent.category_or_item = '/message/intent cannot have both properties item and category'
    }
  } catch (error: any) {
    logger.error(`Error in checking item and category in /message/intent: ${error.stack}`)
  }

  try {
    if (message.intent?.tags) {
      setValue(`${ApiSequence.INC_SEARCH}_push`, false)
      let tags = checkTagConditions(message, context, ApiSequence.INC_SEARCH)
      if (tags) {
        businessErrors.intent = { ...businessErrors.intent, tags }
      }
    } else {
      businessErrors.intent = '/message/intent should have a required property tags'
    }
  } catch (error: any) {
    logger.error(`Error in checking tags in /message/intent: ${error.stack}`)
  }
}

function formatErrorBuckets(schemaErrors: any, businessErrors: any, stateless?: boolean, schemaValidation?: boolean) {
  const hasSchema = Object.keys(schemaErrors).length > 0
  const hasBusiness = Object.keys(businessErrors).length > 0

  if (stateless) {
    if (schemaValidation === true) return hasSchema ? { schemaErrors } : false
    if (schemaValidation === false) return hasBusiness ? { businessErrors } : false
    if (!hasSchema && !hasBusiness) return false
    return { schemaErrors, businessErrors }
  }

  if (schemaValidation === true) return hasSchema ? { schemaErrors } : false
  if (schemaValidation === false) return hasBusiness ? { businessErrors } : false
  return { schemaErrors, businessErrors }
}