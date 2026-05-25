import express from 'express';
import cors from 'cors';
import cookieParser from 'cookie-parser';
import dotenv from 'dotenv';
import mongoose from 'mongoose';

dotenv.config();

const connectDB = async () => {
  try {
    const conn = await mongoose.connect(process.env.MONGODB_URI);
    console.log(`MongoDB Connected: ${conn.connection.host}`);
  } catch (error) {
    console.error(`MongoDB Connection Error: ${error.message}`);
    process.exit(1);
  }
};

mongoose.connection.on('disconnected', () => console.log('MongoDB disconnected'));
mongoose.connection.on('error', (err) => console.error(`MongoDB connection error: ${err}`));

const petSchema = new mongoose.Schema({
  petName: { type: String, required: [true, 'Pet name is required'], trim: true },
  species: { type: String, required: [true, 'Species is required'], enum: ['Dog', 'Cat', 'Bird', 'Rabbit', 'Fish', 'Hamster'], trim: true },
  breed: { type: String, required: [true, 'Breed is required'], trim: true },
  age: { type: Number, required: [true, 'Age is required'], min: [0, 'Age cannot be negative'] },
  gender: { type: String, required: [true, 'Gender is required'], enum: ['Male', 'Female', 'Unknown'] },
  image: { type: String, required: [true, 'Image URL is required'] },
  healthStatus: { type: String, required: [true, 'Health status is required'], trim: true },
  vaccinationStatus: { type: String, required: [true, 'Vaccination status is required'], trim: true },
  location: { type: String, required: [true, 'Location is required'], trim: true },
  adoptionFee: { type: Number, required: [true, 'Adoption fee is required'], min: [0, 'Adoption fee cannot be negative'] },
  description: { type: String, required: [true, 'Description is required'], trim: true },
  ownerEmail: { type: String, required: [true, 'Owner email is required'], trim: true, lowercase: true },
  adopted: { type: Boolean, default: false },
  createdAt: { type: Date, default: Date.now }
}, { timestamps: true });

petSchema.index({ species: 1 });
petSchema.index({ adopted: 1 });
petSchema.index({ ownerEmail: 1 });
petSchema.index({ petName: 'text', breed: 'text', description: 'text' });

const Pet = mongoose.model('Pet', petSchema);

const adoptionRequestSchema = new mongoose.Schema({
  petId: { type: mongoose.Schema.Types.ObjectId, ref: 'Pet', required: [true, 'Pet ID is required'] },
  userName: { type: String, required: [true, 'User name is required'], trim: true },
  userEmail: { type: String, required: [true, 'User email is required'], trim: true, lowercase: true },
  pickupDate: { type: Date, required: [true, 'Pickup date is required'] },
  message: { type: String, required: [true, 'Message is required'], trim: true },
  status: { type: String, enum: ['pending', 'approved', 'rejected'], default: 'pending' },
  requestDate: { type: Date, default: Date.now }
}, { timestamps: true });

adoptionRequestSchema.index({ petId: 1 });
adoptionRequestSchema.index({ userEmail: 1 });
adoptionRequestSchema.index({ status: 1 });
adoptionRequestSchema.index({ petId: 1, userEmail: 1 });

const AdoptionRequest = mongoose.model('AdoptionRequest', adoptionRequestSchema);

export class AppError extends Error {
  constructor(message, statusCode, code, details = null) {
    super(message);
    this.statusCode = statusCode;
    this.code = code;
    this.details = details;
    this.isOperational = true;
    Error.captureStackTrace(this, this.constructor);
  }
}

const asyncHandler = (fn) => (req, res, next) => {
  Promise.resolve(fn(req, res, next)).catch(next);
};

const sendSuccess = (res, data, message = null, statusCode = 200) => {
  const response = { success: true, data };
  if (message) response.message = message;
  return res.status(statusCode).json(response);
};

const getDb = () => mongoose.connection.db;

const extractToken = (req) => {
  const header = req.headers.authorization;
  if (header?.startsWith('Bearer ')) return header.slice(7);
  return null;
};

const findUserBySessionToken = async (token) => {
  if (!token) return null;
  try {
    const db = getDb();
    const session = await db.collection('session').findOne({ token });
    if (!session) return null;
    if (new Date(session.expiresAt) < new Date()) return null;
    const user = await db.collection('user').findOne({ _id: session.userId });
    if (!user) return null;
    return {
      _id: user._id.toString(),
      id: user._id.toString(),
      email: user.email,
      fullName: user.name || user.email,
      role: user.role || 'ADOPTER',
      photoURL: user.image || null,
      emailVerified: user.emailVerified,
      createdAt: user.createdAt,
    };
  } catch {
    return null;
  }
};

const requireAuth = async (req, res, next) => {
  try {
    const token = extractToken(req);
    const user = await findUserBySessionToken(token);
    if (!user) {
      return res.status(401).json({
        success: false,
        error: { code: 'MISSING_TOKEN', message: 'Authentication required' },
      });
    }
    req.user = user;
    next();
  } catch {
    return res.status(500).json({ success: false, message: 'Authentication error' });
  }
};

const errorHandler = (err, req, res, next) => {
  console.error('Error:', {
    message: err.message, path: req.path, method: req.method, timestamp: new Date().toISOString()
  });

  let statusCode = err.statusCode || 500;
  let response = {
    success: false,
    error: { code: err.code || 'INTERNAL_ERROR', message: err.message || 'An unexpected error occurred' }
  };

  if (err.name === 'ValidationError') {
    statusCode = 400;
    response.error.code = 'VALIDATION_ERROR';
    response.error.details = {};
    if (err.errors) Object.keys(err.errors).forEach(key => { response.error.details[key] = err.errors[key].message; });
  }

  if (err.code === 11000) {
    statusCode = 409;
    response.error.code = 'DUPLICATE_ERROR';
    response.error.message = `${Object.keys(err.keyPattern)[0]} already exists`;
  }

  if (err.name === 'CastError') {
    statusCode = 404;
    response.error.code = 'RESOURCE_NOT_FOUND';
    response.error.message = 'Resource not found';
  }

  if (err.name === 'JsonWebTokenError' || err.name === 'TokenExpiredError') {
    statusCode = 401;
    response.error.code = err.name === 'JsonWebTokenError' ? 'INVALID_TOKEN' : 'TOKEN_EXPIRED';
    response.error.message = err.name === 'JsonWebTokenError' ? 'Invalid authentication token' : 'Authentication token has expired';
  }

  if (err.isOperational) {
    statusCode = err.statusCode;
    response.error.code = err.code;
    response.error.message = err.message;
    if (err.details) response.error.details = err.details;
  }

  if (process.env.NODE_ENV === 'production' && statusCode === 500) {
    response.error.message = 'An unexpected error occurred';
  }

  res.status(statusCode).json(response);
};

const petService = {
  getAllPets: async (options) => {
    const { search, species, sort, page, limit } = options;
    const query = {};
    if (search) query.petName = { $regex: search, $options: 'i' };
    if (species) {
      const speciesArray = species.split(',').map(s => s.trim());
      query.species = { $in: speciesArray };
    }
    let sortOption = { createdAt: -1 };
    if (sort === 'age-asc') sortOption = { age: 1 };
    else if (sort === 'age-desc') sortOption = { age: -1 };
    else if (sort === 'price-asc') sortOption = { adoptionFee: 1 };
    else if (sort === 'price-desc') sortOption = { adoptionFee: -1 };
    else if (sort === 'name-asc') sortOption = { petName: 1 };
    else if (sort === 'name-desc') sortOption = { petName: -1 };
    const skip = (page - 1) * limit;
    const [pets, total] = await Promise.all([
      Pet.find(query).sort(sortOption).skip(skip).limit(limit).lean(),
      Pet.countDocuments(query)
    ]);
    return { pets, pagination: { currentPage: page, totalPages: Math.ceil(total / limit), totalItems: total, itemsPerPage: limit } };
  },

  getPetById: async (petId) => {
    const pet = await Pet.findById(petId).lean();
    if (!pet) throw new AppError('Pet not found', 404, 'RESOURCE_NOT_FOUND');
    return pet;
  },

  createPet: async (petData) => {
    const requiredFields = ['petName', 'species', 'breed', 'age', 'gender', 'image', 'healthStatus', 'vaccinationStatus', 'location', 'adoptionFee', 'description', 'ownerEmail'];
    for (const field of requiredFields) {
      if (!petData[field] && petData[field] !== 0) throw new AppError(`${field} is required`, 400, 'VALIDATION_ERROR');
    }
    if (petData.age < 0) throw new AppError('Age cannot be negative', 400, 'VALIDATION_ERROR');
    if (petData.adoptionFee < 0) throw new AppError('Adoption fee cannot be negative', 400, 'VALIDATION_ERROR');
    if (!['Male', 'Female', 'Unknown'].includes(petData.gender)) throw new AppError('Gender must be Male, Female, or Unknown', 400, 'VALIDATION_ERROR');
    return await Pet.create(petData);
  },

  updatePet: async (petId, updateData, userEmail) => {
    const pet = await Pet.findById(petId);
    if (!pet) throw new AppError('Pet not found', 404, 'RESOURCE_NOT_FOUND');
    if (pet.ownerEmail !== userEmail) throw new AppError('You are not authorized to update this pet listing', 403, 'INSUFFICIENT_PERMISSIONS');
    delete updateData.ownerEmail;
    if (updateData.age !== undefined && updateData.age < 0) throw new AppError('Age cannot be negative', 400, 'VALIDATION_ERROR');
    if (updateData.adoptionFee !== undefined && updateData.adoptionFee < 0) throw new AppError('Adoption fee cannot be negative', 400, 'VALIDATION_ERROR');
    if (updateData.gender && !['Male', 'Female', 'Unknown'].includes(updateData.gender)) throw new AppError('Gender must be Male, Female, or Unknown', 400, 'VALIDATION_ERROR');
    Object.assign(pet, updateData);
    return await pet.save();
  },

  deletePet: async (petId, userEmail) => {
    const pet = await Pet.findById(petId);
    if (!pet) throw new AppError('Pet not found', 404, 'RESOURCE_NOT_FOUND');
    if (pet.ownerEmail !== userEmail) throw new AppError('You are not authorized to delete this pet listing', 403, 'INSUFFICIENT_PERMISSIONS');
    await AdoptionRequest.deleteMany({ petId });
    await Pet.findByIdAndDelete(petId);
    return { message: 'Pet listing deleted successfully' };
  },

  getMyListings: async (userEmail) => {
    return await Pet.find({ ownerEmail: userEmail }).sort({ createdAt: -1 }).lean();
  },
};

const adoptionService = {
  createAdoptionRequest: async (requestData) => {
    const { petId, userName, userEmail, pickupDate, message } = requestData;
    if (!petId || !userName || !userEmail || !pickupDate || !message) throw new AppError('All fields are required', 400, 'VALIDATION_ERROR');
    const pet = await Pet.findById(petId);
    if (!pet) throw new AppError('Pet not found', 404, 'RESOURCE_NOT_FOUND');
    if (pet.adopted) throw new AppError('This pet has already been adopted', 400, 'PET_ALREADY_ADOPTED');
    if (pet.ownerEmail === userEmail) throw new AppError('You cannot submit an adoption request for your own pet', 403, 'OWNER_CANNOT_ADOPT');
    const existingRequest = await AdoptionRequest.findOne({ petId, userEmail, status: { $in: ['pending', 'approved'] } });
    if (existingRequest) throw new AppError('You already have a pending or approved request for this pet', 400, 'DUPLICATE_REQUEST');
    const pickupDateTime = new Date(pickupDate);
    if (pickupDateTime <= new Date()) throw new AppError('Pickup date must be in the future', 400, 'INVALID_DATE');
    return await AdoptionRequest.create({ petId, userName, userEmail, pickupDate: pickupDateTime, message, status: 'pending' });
  },

  getMyRequests: async (userEmail) => {
    return await AdoptionRequest.find({ userEmail }).populate('petId').sort({ requestDate: -1 }).lean();
  },

  getRequestsForPet: async (petId, userEmail) => {
    const pet = await Pet.findById(petId);
    if (!pet) throw new AppError('Pet not found', 404, 'RESOURCE_NOT_FOUND');
    if (pet.ownerEmail !== userEmail) throw new AppError('You are not authorized to view requests for this pet', 403, 'INSUFFICIENT_PERMISSIONS');
    return await AdoptionRequest.find({ petId }).sort({ requestDate: -1 }).lean();
  },

  approveRequest: async (requestId, userEmail) => {
    const request = await AdoptionRequest.findById(requestId);
    if (!request) throw new AppError('Adoption request not found', 404, 'RESOURCE_NOT_FOUND');
    const pet = await Pet.findById(request.petId);
    if (!pet) throw new AppError('Pet not found', 404, 'RESOURCE_NOT_FOUND');
    if (pet.ownerEmail !== userEmail) throw new AppError('You are not authorized to approve this request', 403, 'INSUFFICIENT_PERMISSIONS');
    if (request.status === 'approved') throw new AppError('This request has already been approved', 400, 'REQUEST_ALREADY_APPROVED');
    if (request.status === 'rejected') throw new AppError('This request has already been rejected', 400, 'REQUEST_ALREADY_REJECTED');
    if (pet.adopted) throw new AppError('This pet has already been adopted', 400, 'PET_ALREADY_ADOPTED');
    request.status = 'approved';
    await request.save();
    pet.adopted = true;
    await pet.save();
    await AdoptionRequest.updateMany({ petId: request.petId, _id: { $ne: requestId }, status: 'pending' }, { status: 'rejected' });
    return request;
  },

  rejectRequest: async (requestId, userEmail) => {
    const request = await AdoptionRequest.findById(requestId);
    if (!request) throw new AppError('Adoption request not found', 404, 'RESOURCE_NOT_FOUND');
    const pet = await Pet.findById(request.petId);
    if (!pet) throw new AppError('Pet not found', 404, 'RESOURCE_NOT_FOUND');
    if (pet.ownerEmail !== userEmail) throw new AppError('You are not authorized to reject this request', 403, 'INSUFFICIENT_PERMISSIONS');
    if (request.status === 'approved') throw new AppError('This request has already been approved', 400, 'REQUEST_ALREADY_APPROVED');
    if (request.status === 'rejected') throw new AppError('This request has already been rejected', 400, 'REQUEST_ALREADY_REJECTED');
    request.status = 'rejected';
    return await request.save();
  },

  cancelRequest: async (requestId, userEmail) => {
    const request = await AdoptionRequest.findById(requestId);
    if (!request) throw new AppError('Adoption request not found', 404, 'RESOURCE_NOT_FOUND');
    if (request.userEmail !== userEmail) throw new AppError('You are not authorized to cancel this request', 403, 'INSUFFICIENT_PERMISSIONS');
    if (request.status === 'approved') throw new AppError('Cannot cancel an approved request. Please contact the pet owner.', 400, 'CANNOT_CANCEL_APPROVED');
    await AdoptionRequest.findByIdAndDelete(requestId);
    return { message: 'Adoption request cancelled successfully' };
  },
};

const petController = {
  getAllPets: asyncHandler(async (req, res) => {
    const { search, species, sort, page = 1, limit = 10 } = req.query;
    const result = await petService.getAllPets({ search, species, sort, page: parseInt(page), limit: parseInt(limit) });
    sendSuccess(res, result, 'Pets retrieved successfully');
  }),

  getPetById: asyncHandler(async (req, res) => {
    const pet = await petService.getPetById(req.params.id);
    sendSuccess(res, { pet }, 'Pet retrieved successfully');
  }),

  createPet: asyncHandler(async (req, res) => {
    const pet = await petService.createPet({ ...req.body, ownerEmail: req.user.email });
    sendSuccess(res, { pet }, 'Pet listing created successfully', 201);
  }),

  updatePet: asyncHandler(async (req, res) => {
    const pet = await petService.updatePet(req.params.id, req.body, req.user.email);
    sendSuccess(res, { pet }, 'Pet listing updated successfully');
  }),

  deletePet: asyncHandler(async (req, res) => {
    await petService.deletePet(req.params.id, req.user.email);
    sendSuccess(res, null, 'Pet listing deleted successfully');
  }),

  getMyListings: asyncHandler(async (req, res) => {
    const pets = await petService.getMyListings(req.user.email);
    sendSuccess(res, { pets }, 'Your listings retrieved successfully');
  }),
};

const adoptionController = {
  createAdoptionRequest: asyncHandler(async (req, res) => {
    const { petId, pickupDate, message } = req.body;
    const request = await adoptionService.createAdoptionRequest({ petId, userName: req.user.fullName, userEmail: req.user.email, pickupDate, message });
    sendSuccess(res, { request }, 'Adoption request submitted successfully', 201);
  }),

  getMyRequests: asyncHandler(async (req, res) => {
    const requests = await adoptionService.getMyRequests(req.user.email);
    sendSuccess(res, { requests }, 'Your adoption requests retrieved successfully');
  }),

  getRequestsForPet: asyncHandler(async (req, res) => {
    const requests = await adoptionService.getRequestsForPet(req.params.petId, req.user.email);
    sendSuccess(res, { requests }, 'Adoption requests retrieved successfully');
  }),

  approveRequest: asyncHandler(async (req, res) => {
    const request = await adoptionService.approveRequest(req.params.id, req.user.email);
    sendSuccess(res, { request }, 'Adoption request approved successfully');
  }),

  rejectRequest: asyncHandler(async (req, res) => {
    const request = await adoptionService.rejectRequest(req.params.id, req.user.email);
    sendSuccess(res, { request }, 'Adoption request rejected successfully');
  }),

  cancelRequest: asyncHandler(async (req, res) => {
    await adoptionService.cancelRequest(req.params.id, req.user.email);
    sendSuccess(res, null, 'Adoption request cancelled successfully');
  }),
};

const app = express();

connectDB();

const allowedOrigins = [
  ...(process.env.CLIENT_URL || '').split(',').map(s => s.trim()).filter(Boolean),
  'http://localhost:3000',
  'http://localhost:3001',
  'http://localhost:5173',
];

app.use(cors({
  origin: function (origin, callback) {
    if (!origin || allowedOrigins.includes(origin)) {
      callback(null, true);
    } else {
      callback(null, false);
    }
  },
  credentials: true
}));
app.use(express.json());
app.use(express.urlencoded({ extended: true }));
app.use(cookieParser());

const petRouter = express.Router();
petRouter.get('/', petController.getAllPets);
petRouter.get('/my-listings', requireAuth, petController.getMyListings);
petRouter.get('/:id', petController.getPetById);
petRouter.post('/', requireAuth, petController.createPet);
petRouter.put('/:id', requireAuth, petController.updatePet);
petRouter.delete('/:id', requireAuth, petController.deletePet);
app.use('/api/pets', petRouter);

const adoptionRouter = express.Router();
adoptionRouter.use(requireAuth);
adoptionRouter.post('/', adoptionController.createAdoptionRequest);
adoptionRouter.get('/my-requests', adoptionController.getMyRequests);
adoptionRouter.get('/pet/:petId', adoptionController.getRequestsForPet);
adoptionRouter.patch('/:id/approve', adoptionController.approveRequest);
adoptionRouter.patch('/:id/reject', adoptionController.rejectRequest);
adoptionRouter.delete('/:id', adoptionController.cancelRequest);
app.use('/api/adoption-requests', adoptionRouter);

app.get('/', (req, res) => {
  res.json({ success: true, message: 'Pet Adoption House API', endpoints: { pets: '/api/pets', adoptionRequests: '/api/adoption-requests' } });
});

app.use(errorHandler);

const PORT = process.env.PORT || 5000;
app.listen(PORT, () => {
  console.log(`Server running on port ${PORT}`);
});

export default app;
